import { NETWORK_TRACE_CHANNEL, type NetworkTraceBroker } from './registry.ts';
import type {
  CompletedNetworkTraceRecord,
  NetworkAttemptRecord,
  NetworkAttemptTransport,
  NetworkDurationMetric,
  NetworkPhaseName,
  NetworkPhaseSpan,
  NetworkTraceRecord,
  NetworkTraceStatus,
} from './types.ts';
import type { NetworkTracesRepo } from '../repo/network-traces-sql.ts';
import type { BackgroundScheduler } from '@floway-dev/platform';
import { isAbortError } from '@floway-dev/provider';

const activeTraces = new Map<string, NetworkTraceRecord>();

export const listActiveNetworkTraces = (): NetworkTraceRecord[] =>
  [...activeTraces.values()]
    .map(cloneTrace)
    .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));

export const getActiveNetworkTrace = (id: string): NetworkTraceRecord | null => {
  const trace = activeTraces.get(id);
  return trace ? cloneTrace(trace) : null;
};

export const buildNetworkSearchText = (record: NetworkTraceRecord): string => [
  record.id,
  record.method,
  record.host,
  record.path,
  record.upstreamName ?? '',
  record.errorMessage ?? '',
  ...record.attempts.flatMap(a => [
    a.transport,
    a.proxyName ?? '',
    a.proxyKind ?? '',
    a.proxyEndpoint ?? '',
    a.errorStage ?? '',
    a.errorMessage ?? '',
  ]),
].join(' ').toLowerCase();

const SETUP_PHASES = new Set<NetworkPhaseName>([
  'tcp_connect',
  'outer_tls',
  'proxy_handshake',
  'inner_tls',
  'send_request',
]);

const TLS_PHASES = new Set<NetworkPhaseName>(['outer_tls', 'inner_tls']);

export const computeNetworkMetricMs = (
  record: NetworkTraceRecord,
  metric: NetworkDurationMetric,
  nowMs: number = Date.now(),
): number => {
  const totalMs = record.totalMs ?? Math.max(0, nowMs - record.startedAt);
  if (metric === 'total') return totalMs;
  let sum = 0;
  for (const attempt of record.attempts) {
    for (const span of attempt.phases) {
      const include = metric === 'setup'
        ? SETUP_PHASES.has(span.phase)
        : metric === 'tls'
          ? TLS_PHASES.has(span.phase)
          : span.phase !== 'response_body';
      if (!include) continue;
      sum += span.durationMs ?? Math.max(0, totalMs - span.startOffsetMs);
    }
  }
  return sum;
};

export const matchesNetworkTraceFilter = (
  record: NetworkTraceRecord,
  filter: {
    q?: string | undefined;
    status?: NetworkTraceStatus | undefined;
    metric?: NetworkDurationMetric | undefined;
    minMs?: number | undefined;
  },
): boolean => {
  if (filter.status !== undefined && record.status !== filter.status) return false;
  if (filter.minMs !== undefined) {
    const metric = filter.metric ?? 'total';
    if (computeNetworkMetricMs(record, metric) < filter.minMs) return false;
  }
  if (filter.q && !buildNetworkSearchText(record).includes(filter.q.toLowerCase())) {
    return false;
  }
  return true;
};

const cloneTrace = <T extends NetworkTraceRecord>(record: T): T => ({
  ...record,
  attempts: record.attempts.map(attempt => ({
    ...attempt,
    phases: attempt.phases.map(phase => ({ ...phase })),
  })),
});

const errorText = (error: unknown): string => {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? `: ${error.cause.message}` : '';
    return `${error.message}${cause}`.slice(0, 500);
  }
  return String(error).slice(0, 500);
};

export interface StartNetworkTraceInput {
  method: string;
  url: string;
  upstreamId: string | null;
  upstreamName: string | null;
  repo: NetworkTracesRepo | null;
  broker: NetworkTraceBroker | null;
  backgroundScheduler?: BackgroundScheduler | undefined;
}

export interface StartNetworkAttemptInput {
  transport: NetworkAttemptTransport;
  proxyId: string | null;
  proxyName: string | null;
  proxyKind: string | null;
  proxyEndpoint: string | null;
}

export interface ActiveNetworkAttempt {
  startPhase(phase: NetworkPhaseName, detail?: { requestBytes?: number }): void;
  endPhase(phase: NetworkPhaseName, detail?: { httpStatus?: number }): void;
  fail(errorStage: string | null, error: unknown): void;
  attachResponse(response: Response): Response;
}

export interface ActiveNetworkTrace {
  readonly id: string;
  startAttempt(input: StartNetworkAttemptInput): ActiveNetworkAttempt;
  fail(status: 'failed' | 'aborted', error: unknown): void;
}

const sanitizeUrl = (rawUrl: string): { url: string; host: string; path: string } => {
  try {
    const parsed = new URL(rawUrl);
    // Strip userinfo and query string so credentials like `?api_key=...` never
    // reach the live network stream or persisted diagnostics.
    return {
      url: `${parsed.origin}${parsed.pathname}`,
      host: parsed.host,
      path: parsed.pathname,
    };
  } catch {
    return { url: rawUrl.split('?')[0] ?? rawUrl, host: rawUrl, path: '' };
  }
};

export const startNetworkTrace = (input: StartNetworkTraceInput): ActiveNetworkTrace => {
  const startedAt = Date.now();
  const startedMono = performance.now();
  const { url, host, path } = sanitizeUrl(input.url);
  const record: NetworkTraceRecord = {
    id: crypto.randomUUID(),
    startedAt,
    finishedAt: null,
    totalMs: null,
    status: 'in_flight',
    currentPhase: null,
    method: input.method.toUpperCase(),
    url,
    host,
    path,
    upstreamId: input.upstreamId,
    upstreamName: input.upstreamName,
    httpStatus: null,
    errorMessage: null,
    attempts: [],
  };

  let settled = false;
  let publishChain = Promise.resolve();
  activeTraces.set(record.id, record);

  const enqueue = (run: () => Promise<void>): void => {
    publishChain = publishChain.then(run);
    if (input.backgroundScheduler) {
      input.backgroundScheduler(publishChain);
    }
  };

  const publishLive = (): void => {
    const { broker } = input;
    if (!broker) return;
    const snapshot = cloneTrace(record);
    enqueue(async () => {
      try {
        await broker.publish(NETWORK_TRACE_CHANNEL, { type: 'upsert', record: snapshot });
      } catch (err) {
        console.warn('[network] failed to publish network trace event:', err);
      }
    });
  };

  publishLive();

  const offsetMs = (): number => Math.max(0, Math.round(performance.now() - startedMono));

  const finalize = (status: Exclude<NetworkTraceStatus, 'in_flight'>, error?: unknown): void => {
    if (settled) return;
    settled = true;
    const nowOffset = offsetMs();
    for (const attempt of record.attempts) {
      for (const phase of attempt.phases) {
        phase.durationMs ??= Math.max(0, nowOffset - phase.startOffsetMs);
      }
      attempt.durationMs ??= Math.max(0, nowOffset - attempt.startOffsetMs);
    }

    const terminal: CompletedNetworkTraceRecord = cloneTrace({
      ...record,
      status,
      currentPhase: null,
      finishedAt: Date.now(),
      totalMs: nowOffset,
      errorMessage: record.errorMessage ?? (error !== undefined ? errorText(error) : null),
    });

    activeTraces.delete(record.id);

    enqueue(async () => {
      if (input.repo) {
        try {
          await input.repo.insert(terminal);
        } catch (err) {
          console.warn('[network] failed to persist network trace:', err);
        }
      }
      if (input.broker) {
        try {
          await input.broker.publish(NETWORK_TRACE_CHANNEL, { type: 'upsert', record: terminal });
        } catch (err) {
          console.warn('[network] failed to publish terminal network trace:', err);
        }
      }
    });
  };

  return {
    id: record.id,
    startAttempt(attemptInput) {
      const attemptStartOffset = offsetMs();
      const attempt: NetworkAttemptRecord = {
        index: record.attempts.length,
        transport: attemptInput.transport,
        proxyId: attemptInput.proxyId,
        proxyName: attemptInput.proxyName,
        proxyKind: attemptInput.proxyKind,
        proxyEndpoint: attemptInput.proxyEndpoint,
        startOffsetMs: attemptStartOffset,
        durationMs: null,
        httpStatus: null,
        requestBytes: null,
        responseBytes: null,
        lastChunkAt: null,
        errorStage: null,
        errorMessage: null,
        phases: [],
      };
      record.attempts.push(attempt);
      publishLive();

      const closeOpenPhases = (nowOffset: number): void => {
        for (const span of attempt.phases) {
          span.durationMs ??= Math.max(0, nowOffset - span.startOffsetMs);
        }
      };

      const startPhase = (phase: NetworkPhaseName, detail?: { requestBytes?: number }): void => {
        if (settled) return;
        const nowOffset = offsetMs();
        closeOpenPhases(nowOffset);
        if (detail?.requestBytes !== undefined) {
          attempt.requestBytes = detail.requestBytes;
        }
        const span: NetworkPhaseSpan = {
          phase,
          startOffsetMs: nowOffset,
          durationMs: null,
        };
        attempt.phases.push(span);
        record.currentPhase = phase;
        publishLive();
      };

      const endPhase = (phase: NetworkPhaseName, detail?: { httpStatus?: number }): void => {
        if (settled) return;
        const nowOffset = offsetMs();
        for (let i = attempt.phases.length - 1; i >= 0; i -= 1) {
          const span = attempt.phases[i]!;
          if (span.phase === phase && span.durationMs === null) {
            span.durationMs = Math.max(0, nowOffset - span.startOffsetMs);
            break;
          }
        }
        if (detail?.httpStatus !== undefined) {
          attempt.httpStatus = detail.httpStatus;
          record.httpStatus = detail.httpStatus;
        }
        publishLive();
      };

      return {
        startPhase,
        endPhase,
        fail(errorStage, error) {
          if (settled) return;
          const nowOffset = offsetMs();
          closeOpenPhases(nowOffset);
          attempt.durationMs = Math.max(0, nowOffset - attemptStartOffset);
          attempt.errorStage = errorStage;
          attempt.errorMessage = errorText(error);
          record.currentPhase = null;
          publishLive();
        },
        attachResponse(response) {
          if (settled) return response;
          attempt.httpStatus = response.status;
          record.httpStatus = response.status;
          const rawBody = response.body;
          if (rawBody === null) {
            attempt.responseBytes = 0;
            attempt.durationMs = Math.max(0, offsetMs() - attemptStartOffset);
            finalize('completed');
            return response;
          }

          attempt.responseBytes = 0;
          startPhase('response_body');
          let responseBytes = 0;
          let lastProgressPublishedAt = 0;
          let cancelled = false;
          const reader = rawBody.getReader();
          const trackedBody = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const { done, value } = await reader.read();
                if (done) {
                  if (!cancelled) {
                    attempt.responseBytes = responseBytes;
                    endPhase('response_body');
                    attempt.durationMs = Math.max(0, offsetMs() - attemptStartOffset);
                    finalize('completed');
                    controller.close();
                  }
                  return;
                }
                responseBytes += value.byteLength;
                attempt.responseBytes = responseBytes;
                attempt.lastChunkAt = Date.now();
                const now = performance.now();
                if (lastProgressPublishedAt === 0 || now - lastProgressPublishedAt >= 500) {
                  lastProgressPublishedAt = now;
                  publishLive();
                }
                controller.enqueue(value);
              } catch (err) {
                if (cancelled) return;
                attempt.responseBytes = responseBytes;
                const status = isAbortError(err) ? 'aborted' : 'failed';
                attempt.errorStage = 'response-body';
                attempt.errorMessage = errorText(err);
                finalize(status, err);
                controller.error(err);
              }
            },
            async cancel(reason) {
              cancelled = true;
              attempt.responseBytes = responseBytes;
              attempt.durationMs = Math.max(0, offsetMs() - attemptStartOffset);
              finalize('aborted', reason);
              await reader.cancel(reason);
            },
          });

          return new Response(trackedBody, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        },
      };
    },
    fail(status, error) {
      finalize(status, error);
    },
  };
};
