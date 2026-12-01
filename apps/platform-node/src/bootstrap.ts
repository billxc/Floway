import { createCopilotCliCredentialProvider } from './copilot-cli-credentials.ts';
import { EventTargetChannelBroker } from './event-target-channel-broker.ts';
import { createNodeExternalResourceFetcher } from './external-resource-fetcher.ts';
import { nodeFetch } from './fetch.ts';
import { FsFileStore } from './fs-file-store.ts';
import { nodeHttpContentDecoders } from './http-content-decoders.ts';
import { createNodeSqliteDatabase } from './node-sqlite-database.ts';
import { createSharpImageProcessor } from './sharp-image-processor.ts';
import { nodeSocketDial } from './socket-dial.ts';
import { SqliteImageCacheStore } from './sqlite-image-cache-store.ts';
import { timingSafeEqual } from './timing-safe-equal.ts';
import { FileDumpStore, initDumpBroker, initDumpStore, initNetworkBroker, initNetworkStore, SqlNetworkTracesRepo } from '@floway-dev/gateway';
import { dumpCodec } from '@floway-dev/gateway/dump-codec';
import type { DumpMetadata } from '@floway-dev/gateway/dump-types';
import { networkTraceCodec } from '@floway-dev/gateway/network-codec';
import type { NetworkTraceEvent } from '@floway-dev/gateway/network-types';
import {
  getEnvOptional,
  IMAGE_CACHE_POLICY,
  initEnv,
  initExternalResourceFetcher,
  initFetch,
  initFileStore,
  initImageCacheStore,
  initImageProcessor,
  initLocalCredentialProvider,
  initRuntimeKind,
  initSocketDial,
  initTimingSafeEqual,
  type SqlDatabase,
} from '@floway-dev/platform';

export const bootstrapNodePlatform = (): { db: SqlDatabase } => {
  initEnv(name => process.env[name]);
  initRuntimeKind('node');
  initLocalCredentialProvider(createCopilotCliCredentialProvider(process.env.FLOWAY_COPILOT_CLI_RUNTIME_PATH));
  initTimingSafeEqual(timingSafeEqual);
  initExternalResourceFetcher(createNodeExternalResourceFetcher());
  initFetch(nodeFetch, nodeHttpContentDecoders);

  const filesDir = getEnvOptional('FLOWAY_FILES_DIR', './data/files');
  const dbPath = getEnvOptional('FLOWAY_DB_PATH', './data/floway.db');

  const files = new FsFileStore(filesDir);
  initFileStore(files);
  initSocketDial(nodeSocketDial);
  const db = createNodeSqliteDatabase(dbPath);
  initImageCacheStore(new SqliteImageCacheStore(db, IMAGE_CACHE_POLICY));
  initImageProcessor(createSharpImageProcessor());
  initDumpStore(new FileDumpStore(db, files));
  initDumpBroker(new EventTargetChannelBroker<DumpMetadata>(dumpCodec));
  initNetworkStore(new SqlNetworkTracesRepo(db));
  initNetworkBroker(new EventTargetChannelBroker<NetworkTraceEvent>(networkTraceCodec));
  return { db };
};
