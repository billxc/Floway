import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';

import { zValidator } from '../middleware/zod-validator.ts';
import { getNetworkBroker, getNetworkStore, NETWORK_TRACE_CHANNEL } from '../network/registry.ts';
import { getActiveNetworkTrace, listActiveNetworkTraces, matchesNetworkTraceFilter } from '../network/tracker.ts';
import type { NetworkTraceRecord } from '../network/types.ts';

const LIST_LIMIT_DEFAULT = 100;
const LIST_LIMIT_MAX = 300;

const statusSchema = z.enum(['in_flight', 'completed', 'failed', 'aborted']);
const metricSchema = z.enum(['setup', 'tls', 'ttfb', 'total']);

const listQuery = z.object({
  limit: z.preprocess(value => value === undefined ? undefined : Number(value), z.number().int().positive().max(LIST_LIMIT_MAX)).exactOptional(),
  beforeStartedAt: z.preprocess(value => value === undefined ? undefined : Number(value), z.number().int().nonnegative()).exactOptional(),
  beforeId: z.string().min(1).exactOptional(),
  q: z.string().trim().max(200).exactOptional(),
  status: statusSchema.exactOptional(),
  metric: metricSchema.exactOptional(),
  minMs: z.preprocess(value => value === undefined ? undefined : Number(value), z.number().int().nonnegative()).exactOptional(),
});

const mergeSnapshot = (
  active: readonly NetworkTraceRecord[],
  persisted: readonly NetworkTraceRecord[],
  limit: number,
): NetworkTraceRecord[] => {
  const seen = new Set<string>();
  const merged: NetworkTraceRecord[] = [];
  for (const record of active) {
    seen.add(record.id);
    merged.push(record);
  }
  for (const record of persisted) {
    if (seen.has(record.id)) continue;
    merged.push(record);
    if (merged.length >= limit) break;
  }
  return merged;
};

export const networkRoutes = new Hono()
  .get('/traces', zValidator('query', listQuery), async c => {
    const { limit = LIST_LIMIT_DEFAULT, beforeStartedAt, beforeId, q, status, metric, minMs } = c.req.valid('query');
    const includeActive = beforeStartedAt === undefined;
    const active = includeActive
      ? listActiveNetworkTraces().filter(record => matchesNetworkTraceFilter(record, { q, status, metric, minMs }))
      : [];
    const persisted = status === 'in_flight'
      ? []
      : await getNetworkStore().list({ limit, beforeStartedAt, beforeId, q, status, metric, minMs });
    return c.json({ records: mergeSnapshot(active, persisted, limit) });
  })
  .get('/traces/:id', async c => {
    const id = c.req.param('id')!;
    const active = getActiveNetworkTrace(id);
    if (active) return c.json(active);
    const persisted = await getNetworkStore().getById(id);
    if (!persisted) return c.json({ error: 'Network trace not found' }, 404);
    return c.json(persisted);
  })
  .delete('/traces', async c => {
    await getNetworkStore().clear();
    return c.json({ ok: true });
  })
  .get('/stream', zValidator('query', listQuery), async c => {
    const { limit = LIST_LIMIT_DEFAULT, q, status, metric, minMs } = c.req.valid('query');
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    const reqSignal = c.req.raw.signal;
    if (reqSignal.aborted) {
      controller.abort();
    } else {
      reqSignal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      reqSignal.removeEventListener('abort', onAbort);
      controller.abort();
    };

    const subscription = getNetworkBroker().subscribe(NETWORK_TRACE_CHANNEL, controller.signal);

    let snapshot: NetworkTraceRecord[];
    try {
      // Include all in-flight records matching non-time filters so a stalled
      // request that later crosses `minMs` appears without needing a new event.
      const active = listActiveNetworkTraces().filter(record => matchesNetworkTraceFilter(record, {
        q,
        status: status === 'in_flight' || status === undefined ? undefined : status,
      }));
      const persisted = status === 'in_flight'
        ? []
        : await getNetworkStore().list({ limit, q, status, metric, minMs });
      snapshot = mergeSnapshot(active, persisted, limit);
    } catch (err) {
      cleanup();
      throw err;
    }

    return streamSSE(c, async stream => {
      stream.onAbort(onAbort);
      try {
        if (controller.signal.aborted) return;
        await stream.writeSSE({ event: 'snapshot', data: JSON.stringify({ records: snapshot }) });
        try {
          for await (const event of subscription) {
            if (controller.signal.aborted) break;
            await stream.writeSSE({ event: 'upsert', data: JSON.stringify(event.record) });
          }
        } catch (err) {
          if (!controller.signal.aborted) throw err;
        }
      } finally {
        cleanup();
      }
    });
  });
