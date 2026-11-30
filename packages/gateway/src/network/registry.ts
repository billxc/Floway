import type { NetworkTraceEvent } from './types.ts';
import type { NetworkTracesRepo } from '../repo/network-traces-sql.ts';
import type { ChannelBroker } from '@floway-dev/platform';

export type NetworkTraceBroker = ChannelBroker<NetworkTraceEvent>;
export type NetworkTraceStore = NetworkTracesRepo;

export const NETWORK_TRACE_CHANNEL = 'global';

let _store: NetworkTraceStore | null = null;
let _broker: NetworkTraceBroker | null = null;

export const initNetworkStore = (store: NetworkTraceStore): void => {
  _store = store;
};

export const getNetworkStore = (): NetworkTraceStore => {
  if (!_store) throw new Error('NetworkTraceStore not initialized — call initNetworkStore() first');
  return _store;
};

export const initNetworkBroker = (broker: NetworkTraceBroker): void => {
  _broker = broker;
};

export const getNetworkBroker = (): NetworkTraceBroker => {
  if (!_broker) throw new Error('NetworkTraceBroker not initialized — call initNetworkBroker() first');
  return _broker;
};
