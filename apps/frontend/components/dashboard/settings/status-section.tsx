'use client';

import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { CheckCircle2, CloudOff, Loader2, RefreshCw, UploadCloud, Wifi } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useOfflineStatus } from '@/hooks/useOfflineStatus';
import { offlineBackend } from '@/utils/api/init';
import { useDateLocale, useTranslation } from '@/utils/context/LanguageContext';

/** Connection and sync state: whether this device is online, and whether it and the server hold the same data. */
export function StatusSection() {
  const { isOnline, isSyncing, pendingChanges, lastSyncAt } = useOfflineStatus();
  const { t } = useTranslation();
  const dateLocale = useDateLocale();

  // Re-render now and then so "last synced 2 minutes ago" stays current.
  const [, setTick] = useState(0);
  useEffect(() => {
    const interval = window.setInterval(() => setTick((tick) => tick + 1), 30_000);
    return () => window.clearInterval(interval);
  }, []);

  const sync = isSyncing
    ? { icon: <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />, title: t('settings.statusSyncing'), desc: t('settings.statusSyncingDesc') }
    : pendingChanges > 0
      ? {
          icon: <UploadCloud className="h-5 w-5 text-amber-600" />,
          title: t('settings.statusPending', { count: pendingChanges }),
          desc: isOnline ? t('settings.statusPendingOnlineDesc') : t('settings.statusPendingOfflineDesc'),
        }
      : isOnline && lastSyncAt
        ? { icon: <CheckCircle2 className="h-5 w-5 text-green-600" />, title: t('settings.statusSynced'), desc: t('settings.statusSyncedDesc') }
        : isOnline
          ? { icon: <RefreshCw className="h-5 w-5 text-muted-foreground" />, title: t('settings.statusNotYetSynced'), desc: t('settings.statusNotYetSyncedDesc') }
          : { icon: <CheckCircle2 className="h-5 w-5 text-muted-foreground" />, title: t('settings.statusNothingPending'), desc: t('settings.statusNothingPendingDesc') };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold mb-2">{t('settings.status')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.statusDesc')}</p>
      </div>

      <div className="border rounded-lg divide-y">
        <div className="flex items-start gap-3 p-4">
          {isOnline ? <Wifi className="h-5 w-5 text-green-600" /> : <CloudOff className="h-5 w-5 text-amber-600" />}
          <div>
            <p className="font-medium">{isOnline ? t('settings.statusOnline') : t('settings.statusOffline')}</p>
            <p className="text-sm text-muted-foreground">
              {isOnline ? t('settings.statusOnlineDesc') : t('settings.statusOfflineDesc')}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3 p-4">
          {sync.icon}
          <div>
            <p className="font-medium">{sync.title}</p>
            <p className="text-sm text-muted-foreground">{sync.desc}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="text-sm text-muted-foreground">
            {lastSyncAt
              ? t('settings.statusLastSynced', { time: formatDistanceToNow(new Date(lastSyncAt), { addSuffix: true, locale: dateLocale }) })
              : t('settings.statusNeverSynced')}
          </p>
          <Button variant="outline" size="sm" onClick={() => void offlineBackend.sync()} disabled={isSyncing}>
            <RefreshCw className={isSyncing ? 'h-4 w-4 mr-2 animate-spin' : 'h-4 w-4 mr-2'} />
            {t('settings.statusSyncNow')}
          </Button>
        </div>
      </div>
    </div>
  );
}
