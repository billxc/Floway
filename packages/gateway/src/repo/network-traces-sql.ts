import { buildNetworkSearchText, computeNetworkMetricMs } from '../network/tracker.ts';
import type { CompletedNetworkTraceRecord, NetworkAttemptRecord, NetworkDurationMetric, NetworkTraceRecord, NetworkTraceStatus } from '../network/types.ts';
import type { SqlBindValue, SqlDatabase } from '@floway-dev/platform';

export const NETWORK_TRACE_RETENTION_MS = 24 * 60 * 60 * 1000;

const METRIC_COLUMN: Record<NetworkDurationMetric, string> = {
  setup: 'setup_ms',
  tls: 'tls_ms',
  ttfb: 'ttfb_ms',
  total: 'total_ms',
};

export interface NetworkTraceListQuery {
  limit: number;
  beforeStartedAt?: number | undefined;
  beforeId?: string | undefined;
  q?: string | undefined;
  status?: NetworkTraceStatus | undefined;
  metric?: NetworkDurationMetric | undefined;
  minMs?: number | undefined;
}

export interface NetworkTracesRepo {
  insert(record: CompletedNetworkTraceRecord): Promise<void>;
  list(query: NetworkTraceListQuery): Promise<NetworkTraceRecord[]>;
  getById(id: string): Promise<NetworkTraceRecord | null>;
  deleteExpired(cutoffMs: number): Promise<void>;
  clear(): Promise<void>;
}

interface NetworkTraceRow {
  id: string;
  started_at: number;
  finished_at: number;
  total_ms: number;
  status: string;
  method: string;
  host: string;
  path: string;
  upstream_id: string | null;
  upstream_name: string | null;
  http_status: number | null;
  error_message: string | null;
  payload_json: string;
}

interface StoredPayload {
  url: string;
  attempts: NetworkAttemptRecord[];
}

const rowToRecord = (row: NetworkTraceRow): NetworkTraceRecord => {
  const payload = JSON.parse(row.payload_json) as StoredPayload;
  return {
    id: row.id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    totalMs: row.total_ms,
    status: row.status as NetworkTraceStatus,
    currentPhase: null,
    method: row.method,
    url: payload.url,
    host: row.host,
    path: row.path,
    upstreamId: row.upstream_id,
    upstreamName: row.upstream_name,
    httpStatus: row.http_status,
    errorMessage: row.error_message,
    attempts: payload.attempts,
  };
};

export class SqlNetworkTracesRepo implements NetworkTracesRepo {
  constructor(private readonly db: SqlDatabase) {}

  async insert(record: CompletedNetworkTraceRecord): Promise<void> {
    const payload: StoredPayload = {
      url: record.url,
      attempts: record.attempts,
    };
    const setupMs = computeNetworkMetricMs(record, 'setup', record.finishedAt);
    const tlsMs = computeNetworkMetricMs(record, 'tls', record.finishedAt);
    const ttfbMs = computeNetworkMetricMs(record, 'ttfb', record.finishedAt);
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO network_traces
          (id, started_at, finished_at, total_ms, setup_ms, tls_ms, ttfb_ms, status, method, host, path, upstream_id, upstream_name, http_status, error_message, search_text, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.id,
        record.startedAt,
        record.finishedAt,
        record.totalMs,
        setupMs,
        tlsMs,
        ttfbMs,
        record.status,
        record.method,
        record.host,
        record.path,
        record.upstreamId,
        record.upstreamName,
        record.httpStatus,
        record.errorMessage,
        buildNetworkSearchText(record),
        JSON.stringify(payload),
      )
      .run();
  }

  async list(query: NetworkTraceListQuery): Promise<NetworkTraceRecord[]> {
    const cutoffMs = Date.now() - NETWORK_TRACE_RETENTION_MS;
    const clauses: string[] = ['started_at >= ?'];
    const params: SqlBindValue[] = [cutoffMs];

    if (query.beforeStartedAt !== undefined && query.beforeId !== undefined) {
      clauses.push('(started_at < ? OR (started_at = ? AND id < ?))');
      params.push(query.beforeStartedAt, query.beforeStartedAt, query.beforeId);
    }
    if (query.status !== undefined) {
      clauses.push('status = ?');
      params.push(query.status);
    }
    if (query.minMs !== undefined) {
      const column = METRIC_COLUMN[query.metric ?? 'total'];
      clauses.push(`${column} >= ?`);
      params.push(query.minMs);
    }
    if (query.q) {
      clauses.push('INSTR(search_text, ?) > 0');
      params.push(query.q.toLowerCase());
    }

    params.push(query.limit);
    const { results } = await this.db
      .prepare(
        `SELECT id, started_at, finished_at, total_ms, status, method, host, path, upstream_id, upstream_name, http_status, error_message, payload_json
         FROM network_traces
         WHERE ${clauses.join(' AND ')}
         ORDER BY started_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(...params)
      .all<NetworkTraceRow>();

    return results.map(rowToRecord);
  }

  async getById(id: string): Promise<NetworkTraceRecord | null> {
    const cutoffMs = Date.now() - NETWORK_TRACE_RETENTION_MS;
    const row = await this.db
      .prepare(
        `SELECT id, started_at, finished_at, total_ms, status, method, host, path, upstream_id, upstream_name, http_status, error_message, payload_json
         FROM network_traces
         WHERE id = ? AND started_at >= ?`,
      )
      .bind(id, cutoffMs)
      .first<NetworkTraceRow>();
    return row ? rowToRecord(row) : null;
  }

  async deleteExpired(cutoffMs: number): Promise<void> {
    await this.db.prepare('DELETE FROM network_traces WHERE started_at < ?').bind(cutoffMs).run();
  }

  async clear(): Promise<void> {
    await this.db.prepare('DELETE FROM network_traces').run();
  }
}
