import type { NetworkDurationMetric, NetworkPhaseName, NetworkPhaseSpan, NetworkTraceRecord } from '@floway-dev/gateway/browser';

export const PHASE_COLORS: Record<NetworkPhaseName, string> = {
  tcp_connect: '#0078d4',
  outer_tls: '#8764b8',
  proxy_handshake: '#c239b3',
  inner_tls: '#e3008c',
  send_request: '#ca5010',
  wait_headers: '#038387',
  response_body: '#107c10',
  direct_fetch: '#4f6bed',
};

export const PHASE_LABEL_KEYS: Record<NetworkPhaseName, string> = {
  tcp_connect: 'monitoring.network.phases.tcpConnect',
  outer_tls: 'monitoring.network.phases.outerTls',
  proxy_handshake: 'monitoring.network.phases.proxyHandshake',
  inner_tls: 'monitoring.network.phases.innerTls',
  send_request: 'monitoring.network.phases.sendRequest',
  wait_headers: 'monitoring.network.phases.waitHeaders',
  response_body: 'monitoring.network.phases.responseBody',
  direct_fetch: 'monitoring.network.phases.directFetch',
};

export const traceElapsedMs = (record: NetworkTraceRecord, nowMs: number): number =>
  record.totalMs ?? Math.max(0, nowMs - record.startedAt);

export const phaseDurationMs = (
  span: NetworkPhaseSpan,
  record: NetworkTraceRecord,
  nowMs: number,
): number => {
  if (span.durationMs !== null) return span.durationMs;
  const total = traceElapsedMs(record, nowMs);
  return Math.max(0, total - span.startOffsetMs);
};

const SETUP_PHASES = new Set<NetworkPhaseName>([
  'tcp_connect',
  'outer_tls',
  'proxy_handshake',
  'inner_tls',
  'send_request',
]);

const TLS_PHASES = new Set<NetworkPhaseName>(['outer_tls', 'inner_tls']);

export const traceMetricMs = (
  record: NetworkTraceRecord,
  metric: NetworkDurationMetric,
  nowMs: number,
): number => {
  const total = traceElapsedMs(record, nowMs);
  if (metric === 'total') return total;
  let sum = 0;
  for (const attempt of record.attempts) {
    for (const span of attempt.phases) {
      const include = metric === 'setup'
        ? SETUP_PHASES.has(span.phase)
        : metric === 'tls'
          ? TLS_PHASES.has(span.phase)
          : span.phase !== 'response_body';
      if (!include) continue;
      sum += phaseDurationMs(span, record, nowMs);
    }
  }
  return sum;
};
