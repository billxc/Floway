import { describe, expect, test } from 'vitest';

import type { NetworkTraceBroker } from '../../src/network/registry.ts';
import { getActiveNetworkTrace, listActiveNetworkTraces, startNetworkTrace } from '../../src/network/tracker.ts';
import type { CompletedNetworkTraceRecord, NetworkTraceEvent } from '../../src/network/types.ts';
import type { NetworkTracesRepo } from '../../src/repo/network-traces-sql.ts';

const createTestFixtures = (): {
  repo: NetworkTracesRepo;
  broker: NetworkTraceBroker;
  saved: CompletedNetworkTraceRecord[];
  events: string[];
} => {
  const saved: CompletedNetworkTraceRecord[] = [];
  const events: string[] = [];
  const repo: NetworkTracesRepo = {
    insert: async record => {
      events.push(`insert:${record.status}`);
      saved.push(record);
    },
    list: async () => saved,
    getById: async id => saved.find(item => item.id === id) ?? null,
    deleteExpired: async cutoffMs => {
      for (let i = saved.length - 1; i >= 0; i -= 1) {
        if (saved[i]!.startedAt < cutoffMs) saved.splice(i, 1);
      }
    },
    clear: async () => { saved.length = 0; },
  };
  const broker: NetworkTraceBroker = {
    publish: async (_channel, event: NetworkTraceEvent) => {
      events.push(`publish:${event.record.status}`);
    },
    subscribe: () => (async function* () { /* unused */ })(),
    closeChannel: async () => {},
  };
  return { repo, broker, saved, events };
};

describe('network trace tracker', () => {
  test('tracks in-flight phases live, persists before terminal broadcast', async () => {
    const { repo, broker, saved, events } = createTestFixtures();
    const pending: Promise<unknown>[] = [];
    const trace = startNetworkTrace({
      method: 'POST',
      url: 'https://user:pass@api.example.com/v1/messages?api_key=SECRET',
      upstreamId: 'up-1',
      upstreamName: 'Primary',
      repo,
      broker,
      backgroundScheduler: task => { pending.push(task); },
    });

    const attempt = trace.startAttempt({
      transport: 'direct_connect',
      proxyId: null,
      proxyName: null,
      proxyKind: null,
      proxyEndpoint: null,
    });
    attempt.startPhase('tcp_connect');
    expect(getActiveNetworkTrace(trace.id)?.currentPhase).toBe('tcp_connect');
    attempt.endPhase('tcp_connect');

    attempt.startPhase('inner_tls');
    expect(getActiveNetworkTrace(trace.id)?.currentPhase).toBe('inner_tls');
    attempt.endPhase('inner_tls');

    attempt.startPhase('send_request', { requestBytes: 128 });
    attempt.endPhase('send_request');

    attempt.startPhase('wait_headers');
    attempt.endPhase('wait_headers', { httpStatus: 200 });

    const raw = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('hello'));
        controller.close();
      },
    }), { status: 200 });

    const tracked = attempt.attachResponse(raw);
    expect(getActiveNetworkTrace(trace.id)?.currentPhase).toBe('response_body');

    expect(await tracked.text()).toBe('hello');
    await Promise.all(pending);

    expect(getActiveNetworkTrace(trace.id)).toBeNull();
    expect(listActiveNetworkTraces().some(item => item.id === trace.id)).toBe(false);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.url).toBe('https://api.example.com/v1/messages');
    expect(saved[0]!.path).toBe('/v1/messages');
    expect(saved[0]!.status).toBe('completed');
    expect(saved[0]!.attempts[0]!.requestBytes).toBe(128);
    expect(saved[0]!.attempts[0]!.responseBytes).toBe(5);
    expect(saved[0]!.attempts[0]!.phases.map(p => p.phase)).toEqual([
      'tcp_connect',
      'inner_tls',
      'send_request',
      'wait_headers',
      'response_body',
    ]);
    expect(events.slice(-2)).toEqual(['insert:completed', 'publish:completed']);
  });

  test('cancelling a pending response body records aborted instead of completed', async () => {
    const { repo, broker, saved } = createTestFixtures();
    const pending: Promise<unknown>[] = [];
    const trace = startNetworkTrace({
      method: 'POST',
      url: 'https://api.example.com/v1/responses',
      upstreamId: 'up-1',
      upstreamName: 'Primary',
      repo,
      broker,
      backgroundScheduler: task => { pending.push(task); },
    });

    const attempt = trace.startAttempt({
      transport: 'direct_connect',
      proxyId: null,
      proxyName: null,
      proxyKind: null,
      proxyEndpoint: null,
    });
    const stalled = new Response(new ReadableStream<Uint8Array>({
      pull() { return new Promise(() => {}); },
    }), { status: 200 });

    const tracked = attempt.attachResponse(stalled);
    const reader = tracked.body!.getReader();
    const pendingRead = reader.read();
    await reader.cancel(new Error('client closed'));
    await pendingRead;
    await Promise.all(pending);

    expect(saved).toHaveLength(1);
    expect(saved[0]!.status).toBe('aborted');
  });
});
