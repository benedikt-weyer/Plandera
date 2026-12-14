'use client';

import { useEffect, useRef } from 'react';
import { CloudOff, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';

import { useOfflineStatus } from '@/hooks/useOfflineStatus';
import { useTranslation } from '@/utils/context/LanguageContext';

/** Shows when the app is working offline or still has changes to send. Hidden otherwise. */
export function OfflineIndicator() {
  const { isOnline, isSyncing, pendingChanges, syncVersion, lastRejected } = useOfflineStatus();
  const { t } = useTranslation();
  const reportedVersion = useRef(syncVersion);

  useEffect(() => {
    if (syncVersion === reportedVersion.current) return;
    reportedVersion.current = syncVersion;
    if (lastRejected > 0) {
      toast.error(t('offline.rejected', { count: lastRejected }));
    }
  }, [syncVersion, lastRejected, t]);

  if (isOnline && pendingChanges === 0) {
    return null;
  }

  const label = isOnline
    ? t('offline.syncing', { count: pendingChanges })
    : pendingChanges > 0
      ? t('offline.offlinePending', { count: pendingChanges })
      : t('offline.offline');

  return (
    <div
      role="status"
      title={label}
      className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground"
    >
      {isOnline || isSyncing ? (
        <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden />
      ) : (
        <CloudOff className="h-3.5 w-3.5" aria-hidden />
      )}
      <span className="hidden sm:inline">{label}</span>
    </div>
  );
}
