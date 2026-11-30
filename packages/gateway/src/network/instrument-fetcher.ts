import { getNetworkBroker, getNetworkStore } from './registry.ts';
import { startNetworkTrace } from './tracker.ts';
import { createFetcher } from '../dial/fetcher.ts';
import type { ProxyEntry } from '../dial/proxy-catalog.ts';
import type { Repo } from '../repo/types.ts';
import type { HttpContentDecoders, HttpRequest } from '@floway-dev/http';
import type { BackgroundScheduler, SocketDial } from '@floway-dev/platform';
import { isAbortError, type Fetcher, type ProxyFallbackEntry } from '@floway-dev/provider';
import {
  ProxyDialError,
  type DialTraceObserver,
  type ProxyConfig,
  type ProxyRequestTarget,
  type RunDirectConnectRequestOptions,
  type RunProxiedRequestOptions,
} from '@floway-dev/proxy';

export interface InstrumentedFetcherInput {
  repo: Pick<Repo, 'proxyBackoffs'>;
  upstreamId: string | null;
  upstreamName: string | null;
  fallbackList: ProxyFallbackEntry[];
  proxyById: Map<string, ProxyEntry>;
  runtimeLocation: string | null;
  runProxied: (
    config: ProxyConfig,
    target: ProxyRequestTarget,
    request: HttpRequest,
    options: RunProxiedRequestOptions,
  ) => Promise<Response>;
  runDirectFetch: Fetcher;
  runDirectConnect: (
    target: ProxyRequestTarget,
    request: HttpRequest,
    options: RunDirectConnectRequestOptions,
  ) => Promise<Response>;
  socketDial: () => SocketDial;
  contentDecoders?: () => HttpContentDecoders;
  backgroundScheduler?: BackgroundScheduler | undefined;
}

export const createInstrumentedFetcher = (input: InstrumentedFetcherInput): Fetcher => {
  // Map by exact ProxyConfig object identity rather than host:port because
  // distinct proxy entries can share an endpoint.
  const proxyMetaByConfig = new Map<ProxyConfig, { id: string; name: string | null }>();
  for (const [id, entry] of input.proxyById) {
    proxyMetaByConfig.set(entry.config, { id, name: entry.name ?? null });
  }

  return async (url, init) => {
    // Capture registry bindings synchronously at call entry rather than inside
    // deferred callbacks so Cloudflare per-request bootstraps cannot drift.
    const store = getNetworkStore();
    const broker = getNetworkBroker();
    const trace = startNetworkTrace({
      method: init.method ?? 'GET',
      url,
      upstreamId: input.upstreamId,
      upstreamName: input.upstreamName,
      repo: store,
      broker,
      backgroundScheduler: input.backgroundScheduler,
    });

    const runProxied: InstrumentedFetcherInput['runProxied'] = async (config, target, request, options) => {
      const meta = proxyMetaByConfig.get(config);
      const attempt = trace.startAttempt({
        transport: 'proxy',
        proxyId: meta?.id ?? null,
        proxyName: meta?.name ?? null,
        proxyKind: config.kind,
        proxyEndpoint: `${config.host}:${config.port}`,
      });
      const dialTrace: DialTraceObserver = {
        onPhaseStart: (phase, detail) => attempt.startPhase(phase, detail),
        onPhaseEnd: (phase, detail) => attempt.endPhase(phase, detail),
      };
      try {
        const response = await input.runProxied(config, target, request, { ...options, trace: dialTrace });
        return attempt.attachResponse(response);
      } catch (err) {
        const stage = isAbortError(err) ? 'aborted' : err instanceof ProxyDialError ? err.stage : null;
        attempt.fail(stage, err);
        throw err;
      }
    };

    const runDirectConnect: InstrumentedFetcherInput['runDirectConnect'] = async (target, request, options) => {
      const attempt = trace.startAttempt({
        transport: 'direct_connect',
        proxyId: null,
        proxyName: null,
        proxyKind: null,
        proxyEndpoint: null,
      });
      const dialTrace: DialTraceObserver = {
        onPhaseStart: (phase, detail) => attempt.startPhase(phase, detail),
        onPhaseEnd: (phase, detail) => attempt.endPhase(phase, detail),
      };
      try {
        const response = await input.runDirectConnect(target, request, { ...options, trace: dialTrace });
        return attempt.attachResponse(response);
      } catch (err) {
        const stage = isAbortError(err) ? 'aborted' : err instanceof ProxyDialError ? err.stage : null;
        attempt.fail(stage, err);
        throw err;
      }
    };

    const runDirectFetch: Fetcher = async (targetUrl, targetInit) => {
      const attempt = trace.startAttempt({
        transport: 'direct_fetch',
        proxyId: null,
        proxyName: null,
        proxyKind: null,
        proxyEndpoint: null,
      });
      attempt.startPhase('direct_fetch');
      try {
        const response = await input.runDirectFetch(targetUrl, targetInit);
        attempt.endPhase('direct_fetch', { httpStatus: response.status });
        return attempt.attachResponse(response);
      } catch (err) {
        attempt.fail(isAbortError(err) ? 'aborted' : 'direct-fetch', err);
        throw err;
      }
    };

    // Instantiate `createFetcher` per call so concurrent calls through the same
    // upstream fetcher (e.g. Promise.allSettled) keep isolated traces and attempts.
    const fetcher = createFetcher({
      repo: input.repo,
      upstreamId: input.upstreamId,
      fallbackList: input.fallbackList,
      proxyById: input.proxyById,
      runtimeLocation: input.runtimeLocation,
      runProxied,
      runDirectFetch,
      runDirectConnect,
      socketDial: input.socketDial,
      ...(input.contentDecoders ? { contentDecoders: input.contentDecoders } : {}),
    });

    try {
      return await fetcher(url, init);
    } catch (err) {
      trace.fail(isAbortError(err) ? 'aborted' : 'failed', err);
      throw err;
    }
  };
};
