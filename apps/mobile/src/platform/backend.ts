import { createNativeOfflineRecordStore } from '@e2ee-lib/offline-provider/records/native';

import { initializeBackend } from '@/utils/api/backend-interface';
import { OfflineBackendImpl } from '@/utils/api/offline-backend-impl';
import RustBackendImpl from '@/utils/api/rust-backend-impl';
import { getStoredCryptKey, storeCryptKey } from '@/utils/cryptography/encryption';

import { storedServer, storeServer, type Server } from './servers';

// The key expires 30 days after it was stored, like an unused session. Whoever
// opens the app in between stays signed in.
const cryptKey = getStoredCryptKey();
if (cryptKey) {
  storeCryptKey(cryptKey);
}

/** The local copy: encrypted records only, and the changes the server has not seen yet. */
export const recordStore = createNativeOfflineRecordStore({ databaseName: 'plandera-offline.db' });

// The store writes a collection in a transaction, and a sync writes them all at
// the same time over one connection, which SQLite refuses. One after another.
const replaceCollection = recordStore.replaceCollection.bind(recordStore);
let lastReplacement: Promise<void> = Promise.resolve();
recordStore.replaceCollection = (collection, records) => {
  const replacement = lastReplacement.then(() => replaceCollection(collection, records));
  lastReplacement = replacement.catch(() => {});
  return replacement;
};

const initialServer = storedServer();
const rustBackend = new RustBackendImpl(initialServer.httpUrl, initialServer.wsUrl);

/** The same offline layer as in the web app: reads fall back to the local copy, writes are queued. */
export const backend = new OfflineBackendImpl(rustBackend, recordStore);
initializeBackend(backend);

export const reconnectRealtime = () => rustBackend.reconnectRealtime();

/** Only while signed out: a session belongs to the server it was made on. */
export function switchServer(server: Server): void {
  storeServer(server);
  rustBackend.updateUrls(server.httpUrl, server.wsUrl);
}
