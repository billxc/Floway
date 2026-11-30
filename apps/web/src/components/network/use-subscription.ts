import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { traceMetricMs } from './format';
import { getCurrentSession } from '../../api/auth';
import { api, callApi } from '../../api/client';
import { getSessionToken } from '../../auth/session';
import { useTranslation } from '../../i18n/translation';
import { errorMessage } from '../../lib/error-message';
import type { NetworkDurationMetric, NetworkTraceRecord, NetworkTraceStatus } from '@floway-dev/gateway/browser';

const PAGE_LIMIT = 100;
const MAX_LIVE_COMPLETED = 300;

export interface NetworkFilter {
  q: string;
  status: NetworkTraceStatus | 'all';
  metric: NetworkDurationMetric | 'none';
  minMs: number | null;
}

export interface NetworkSubscription {
  records: NetworkTraceRecord[];
  hasInFlight: boolean;
  hasOlder: boolean;
  connected: boolean;
  error: string | null;
  dismissError: () => void;
  loadOlder: () => Promise<void>;
  clearHistory: () => Promise<void>;
}

const matchesNonTimeFilter = (record: NetworkTraceRecord, filter: NetworkFilter): boolean => {
  if (filter.status !== 'all' && record.status !== filter.status) return false;
  const q = filter.q.trim().toLowerCase();
  if (q) {
    const haystack = [
      record.id,
      record.method,
      record.host,
      record.path,
      record.upstreamName ?? '',
      record.errorMessage ?? '',
      ...record.attempts.flatMap(a => [a.transport, a.proxyName ?? '', a.proxyKind ?? '', a.proxyEndpoint ?? '', a.errorStage ?? '', a.errorMessage ?? '']),
    ].join(' ').toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
};

const matchesFullFilter = (record: NetworkTraceRecord, filter: NetworkFilter, nowMs: number): boolean => {
  if (!matchesNonTimeFilter(record, filter)) return false;
  if (filter.metric !== 'none' && filter.minMs !== null) {
    if (traceMetricMs(record, filter.metric, nowMs) < filter.minMs) return false;
  }
  return true;
};

const sortRecords = (records: NetworkTraceRecord[]): NetworkTraceRecord[] =>
  [...records].sort((a, b) => {
    if (a.status === 'in_flight' && b.status !== 'in_flight') return -1;
    if (a.status !== 'in_flight' && b.status === 'in_flight') return 1;
    return b.startedAt - a.startedAt || b.id.localeCompare(a.id);
  });

const trimLiveWindow = (records: NetworkTraceRecord[], maxCompleted: number): { records: NetworkTraceRecord[]; evicted: boolean } => {
  let completedSeen = 0;
  let evicted = false;
  const kept = records.filter(record => {
    if (record.status === 'in_flight') return true;
    completedSeen += 1;
    if (completedSeen <= maxCompleted) return true;
    evicted = true;
    return false;
  });
  return { records: kept, evicted };
};

export const useNetworkSubscription = (
  initialRecords: NetworkTraceRecord[],
  filter: NetworkFilter,
  nowMs: number,
): NetworkSubscription => {
  const { t } = useTranslation();
  const [rawRecords, setRawRecords] = useState<NetworkTraceRecord[]>(() => sortRecords(initialRecords));
  const [hasOlder, setHasOlder] = useState(initialRecords.length >= PAGE_LIMIT);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const loadingOlderRef = useRef<number | null>(null);
  const olderAbortRef = useRef<AbortController | null>(null);
  const maxCompletedRef = useRef(MAX_LIVE_COMPLETED);

  const disconnectedRef = useRef('');
  // eslint-disable-next-line react-hooks/refs -- Carry latest localized string into SSE effect without reopening the stream.
  disconnectedRef.current = t('monitoring.network.streamDisconnected');

  const scope = JSON.stringify(filter);
  const [activeScope, setActiveScope] = useState(scope);
  if (activeScope !== scope) {
    setActiveScope(scope);
    setRawRecords(current => current.filter(record => (
      record.status === 'in_flight'
        ? matchesNonTimeFilter(record, filter)
        : matchesFullFilter(record, filter, nowMs)
    )));
    setError(null);
    setHasOlder(true);
    // eslint-disable-next-line react-hooks/refs -- Advance generation and reset live window cap when filters change.
    generationRef.current += 1;
    // eslint-disable-next-line react-hooks/refs -- Reset cap for the new filter scope.
    maxCompletedRef.current = MAX_LIVE_COMPLETED;
  }

  useEffect(() => {
    const token = getSessionToken();
    if (!token) throw new Error('Authenticated network subscription has no session token');

    const params = new URLSearchParams({ session: token, limit: String(PAGE_LIMIT) });
    if (filter.q) params.set('q', filter.q);
    if (filter.status !== 'all') params.set('status', filter.status);
    if (filter.metric !== 'none' && filter.minMs !== null) {
      params.set('metric', filter.metric);
      params.set('minMs', String(filter.minMs));
    }

    const source = new EventSource(`/api/network/stream?${params.toString()}`);

    source.addEventListener('open', () => {
      setConnected(true);
      setError(null);
    });

    source.addEventListener('snapshot', raw => {
      const snapshot = (JSON.parse((raw as MessageEvent).data) as { records: NetworkTraceRecord[] }).records;
      setConnected(true);
      setError(null);
      setRawRecords(current => {
        const snapshotIds = new Set(snapshot.map(record => record.id));
        const oldestCompleted = [...snapshot].reverse().find(record => record.status !== 'in_flight');
        // Preserve already-paginated history older than the reconnect snapshot.
        const tail = oldestCompleted
          ? current.filter(record =>
              record.status !== 'in_flight'
            && !snapshotIds.has(record.id)
            && (record.startedAt < oldestCompleted.startedAt
              || (record.startedAt === oldestCompleted.startedAt && record.id < oldestCompleted.id)))
          : [];
        return sortRecords([...snapshot, ...tail]);
      });
      setHasOlder(current => current || snapshot.length >= PAGE_LIMIT);
    });

    source.addEventListener('upsert', raw => {
      const incoming = JSON.parse((raw as MessageEvent).data) as NetworkTraceRecord;
      const keep = incoming.status === 'in_flight'
        ? matchesNonTimeFilter(incoming, filter)
        : matchesFullFilter(incoming, filter, Date.now());
      let didEvict = false;
      setRawRecords(current => {
        const index = current.findIndex(item => item.id === incoming.id);
        if (!keep) {
          return index === -1 ? current : current.filter(item => item.id !== incoming.id);
        }
        const updated = index === -1
          ? [incoming, ...current]
          : current.map((item, i) => (i === index ? incoming : item));
        const trimmed = trimLiveWindow(sortRecords(updated), maxCompletedRef.current);
        didEvict = trimmed.evicted;
        return trimmed.records;
      });
      if (didEvict) setHasOlder(true);
    });

    source.onerror = () => {
      setConnected(false);
      setError(disconnectedRef.current);
      if (source.readyState === EventSource.CLOSED) {
        void getCurrentSession();
      }
    };

    return () => {
      source.close();
      setConnected(false);
      olderAbortRef.current?.abort();
    };
  }, [filter]);

  const loadOlder = useCallback(async () => {
    const gen = generationRef.current;
    if (loadingOlderRef.current === gen) return;
    const completed = rawRecords.filter(item => item.status !== 'in_flight');
    const last = completed.at(-1);
    if (!last) {
      setHasOlder(false);
      return;
    }

    loadingOlderRef.current = gen;
    const controller = new AbortController();
    olderAbortRef.current = controller;
    try {
      const query: Record<string, string> = {
        limit: String(PAGE_LIMIT),
        beforeStartedAt: String(last.startedAt),
        beforeId: last.id,
      };
      if (filter.q) query.q = filter.q;
      if (filter.status !== 'all') query.status = filter.status;
      if (filter.metric !== 'none' && filter.minMs !== null) {
        query.metric = filter.metric;
        query.minMs = String(filter.minMs);
      }

      const res = await callApi(() => api.api.network.traces.$get({ query }, { init: { signal: controller.signal } }));
      if (generationRef.current !== gen) return;
      if (res.error) {
        setError(res.error.message);
        return;
      }
      const older = res.data.records;
      setHasOlder(older.length >= PAGE_LIMIT);
      setRawRecords(current => {
        const seen = new Set(current.map(item => item.id));
        const appended = older.filter(item => !seen.has(item.id));
        const next = sortRecords([...current, ...appended]);
        maxCompletedRef.current = Math.max(maxCompletedRef.current, next.length);
        return next;
      });
    } catch (err) {
      if (generationRef.current === gen && !controller.signal.aborted) {
        setError(errorMessage(err));
      }
    } finally {
      if (loadingOlderRef.current === gen) loadingOlderRef.current = null;
    }
  }, [filter.metric, filter.minMs, filter.q, filter.status, rawRecords]);

  const clearHistory = useCallback(async () => {
    generationRef.current += 1;
    olderAbortRef.current?.abort();
    loadingOlderRef.current = null;
    const res = await callApi(() => api.api.network.traces.$delete());
    if (res.error) {
      setError(res.error.message);
      return;
    }
    setRawRecords(current => current.filter(item => item.status === 'in_flight'));
    setHasOlder(false);
  }, []);

  const dismissError = useCallback(() => setError(null), []);

  const hasInFlight = useMemo(
    () => rawRecords.some(record => record.status === 'in_flight'),
    [rawRecords],
  );

  const records = useMemo(
    () => rawRecords.filter(record => matchesFullFilter(record, filter, nowMs)),
    [rawRecords, filter, nowMs],
  );

  return { records, hasInFlight, hasOlder, connected, error, dismissError, loadOlder, clearHistory };
};
