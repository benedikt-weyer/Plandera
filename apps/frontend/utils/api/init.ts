/**
 * Initialize the backend implementation
 * This should be called once at app startup
 */

import { createWebOfflineRecordStore } from '@e2ee-lib/offline-provider/records/web';

import { initializeBackend } from './backend-interface';
import { OfflineBackendImpl } from './offline-backend-impl';
import RustBackendImpl from './rust-backend-impl';

function getDefaultBackendUrls(): { httpUrl: string; wsUrl: string } {
  if (typeof window === 'undefined') {
    return {
      httpUrl: 'http://localhost:3001',
      wsUrl: 'ws://localhost:3001',
    };
  }

  const { hostname, origin, protocol, host } = window.location;
  const isLocalDevelopment =
    hostname === 'localhost' || hostname === '127.0.0.1';

  if (isLocalDevelopment) {
    return {
      httpUrl: 'http://localhost:3001',
      wsUrl: 'ws://localhost:3001',
    };
  }

  return {
    httpUrl: origin,
    wsUrl: `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}`,
  };
}

// Initialize immediately with safe defaults so getBackend() never throws.
// In production-like environments, default to the current origin instead of localhost.
// Runtime config from /api/config can still override these values afterwards.
const defaultUrls = getDefaultBackendUrls();
const rustBackend = new RustBackendImpl(defaultUrls.httpUrl, defaultUrls.wsUrl);
// Keeps a local copy (ciphertext only, in IndexedDB) and queues writes while offline.
const offlineBackend = new OfflineBackendImpl(
  rustBackend,
  createWebOfflineRecordStore({ databaseName: 'plandera-offline' }),
);
initializeBackend(offlineBackend);

// Fetch runtime config and update URLs before any user interaction occurs.
if (typeof window !== 'undefined') {
  const runtimeConfigPromise = fetch('/api/config')
    .then((res) => res.json())
    .then((config) => {
      console.log('[init] Runtime config loaded:', config);
      rustBackend.updateUrls(config.backendHttpUrl, config.backendWsUrl);
    })
    .catch((err) => {
      console.warn('[init] Failed to fetch runtime config, using defaults:', err);
    });

  rustBackend.setRuntimeConfigPromise(runtimeConfigPromise);

  // Send whatever was queued in an earlier visit, and refresh the local copy.
  void runtimeConfigPromise.then(() => offlineBackend.sync());
}

export { rustBackend, offlineBackend };
