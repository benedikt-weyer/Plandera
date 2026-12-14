'use client';

import { useSyncExternalStore } from 'react';

import { offlineBackend } from '@/utils/api/init';
import type { OfflineSyncStatus } from '@/utils/api/offline-backend-impl';

const SERVER_STATUS: OfflineSyncStatus = {
  isOnline: true,
  isSyncing: false,
  pendingChanges: 0,
  syncVersion: 0,
  lastRejected: 0,
  lastSyncAt: null,
};

/** Connection and sync state of the offline layer; re-renders when it changes. */
export function useOfflineStatus(): OfflineSyncStatus {
  return useSyncExternalStore(
    (listener) => offlineBackend.subscribeStatus(listener),
    () => offlineBackend.getStatus(),
    () => SERVER_STATUS,
  );
}
