export type NetworkPhaseName =
  | 'tcp_connect'
  | 'outer_tls'
  | 'proxy_handshake'
  | 'inner_tls'
  | 'send_request'
  | 'wait_headers'
  | 'response_body'
  | 'direct_fetch';

export type NetworkAttemptTransport = 'direct_connect' | 'direct_fetch' | 'proxy';

export type NetworkTraceStatus = 'in_flight' | 'completed' | 'failed' | 'aborted';

export type NetworkDurationMetric = 'setup' | 'tls' | 'ttfb' | 'total';

export interface NetworkPhaseSpan {
  phase: NetworkPhaseName;
  /** Offset in ms relative to the trace's `startedAt`. */
  startOffsetMs: number;
  /** Duration in ms; null while this phase is still running. */
  durationMs: number | null;
}

export interface NetworkAttemptRecord {
  index: number;
  transport: NetworkAttemptTransport;
  proxyId: string | null;
  proxyName: string | null;
  proxyKind: string | null;
  proxyEndpoint: string | null;
  startOffsetMs: number;
  durationMs: number | null;
  httpStatus: number | null;
  requestBytes: number | null;
  responseBytes: number | null;
  lastChunkAt?: number | null;
  errorStage: string | null;
  errorMessage: string | null;
  phases: NetworkPhaseSpan[];
}

export interface NetworkTraceRecord {
  id: string;
  startedAt: number;
  finishedAt: number | null;
  totalMs: number | null;
  status: NetworkTraceStatus;
  currentPhase: NetworkPhaseName | null;
  method: string;
  url: string;
  host: string;
  path: string;
  upstreamId: string | null;
  upstreamName: string | null;
  httpStatus: number | null;
  errorMessage: string | null;
  attempts: NetworkAttemptRecord[];
}

export interface CompletedNetworkTraceRecord extends NetworkTraceRecord {
  finishedAt: number;
  totalMs: number;
  status: Exclude<NetworkTraceStatus, 'in_flight'>;
  currentPhase: null;
}

export interface NetworkTraceEvent {
  type: 'upsert';
  record: NetworkTraceRecord;
}
