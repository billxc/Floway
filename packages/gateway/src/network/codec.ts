import type { NetworkTraceEvent } from './types.ts';
import type { ChannelCodec } from '@floway-dev/platform';

export const networkTraceCodec: ChannelCodec<NetworkTraceEvent> = {
  encode: event => JSON.stringify(event),
  decode: raw => JSON.parse(raw) as NetworkTraceEvent,
};
