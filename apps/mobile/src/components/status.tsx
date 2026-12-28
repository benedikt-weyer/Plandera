import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, View } from 'react-native';

import type { Entitlement } from '@/utils/api/types';

import { useTexts } from '../i18n/language';
import { useData } from '../data/store';
import { backend } from '../platform/backend';
import { useColors } from '../theme/theme';
import { Message, Txt } from './ui';

export const useOfflineStatus = () =>
  useSyncExternalStore((listener) => backend.subscribeStatus(listener), () => backend.getStatus());

/** One line while there is no connection or changes still wait to be sent; nothing otherwise. */
export function OfflineLine() {
  const { t } = useTexts();
  const colors = useColors();
  const { isOnline, pendingChanges, syncVersion, lastRejected } = useOfflineStatus();

  useEffect(() => {
    if (lastRejected > 0) Alert.alert(t('offline.rejected', { count: lastRejected }));
  }, [syncVersion]);

  if (isOnline && pendingChanges === 0) return null;
  const text = isOnline
    ? t('offline.syncing', { count: pendingChanges })
    : t(pendingChanges > 0 ? 'offline.offlinePending' : 'offline.offline', { count: pendingChanges });
  return (
    <View accessibilityLiveRegion="polite" className="flex-row items-center justify-center gap-2 bg-sunk px-4 py-1.5">
      <Ionicons name={isOnline ? 'sync' : 'cloud-offline-outline'} size={16} color={colors.inkSoft} />
      <Txt className="text-sm text-ink-soft">{text}</Txt>
    </View>
  );
}

/** The first time on a phone: how far the entries are. */
export function LoadingLine() {
  const { t } = useTexts();
  const { loaded, progress } = useData();
  if (loaded) return null;
  return (
    <View className="gap-2 bg-sunk px-4 py-2">
      <Txt className="text-center text-sm text-ink-soft">{progress?.total ? t('mobile.decrypting', { ...progress }) : t('common.loading')}</Txt>
      <View className="h-1 overflow-hidden rounded-full bg-line">
        <View className="h-1 bg-line-strong" style={{ width: `${progress?.total ? (progress.done / progress.total) * 100 : 0}%` }} />
      </View>
    </View>
  );
}

/** Without a plan the server refuses changes; say so before someone tries. */
export function PlanLine() {
  const { t } = useTexts();
  const { isOnline } = useOfflineStatus();
  const [entitlement, setEntitlement] = useState<Entitlement | null>(null);
  useEffect(() => {
    if (!isOnline) return;
    backend.auth.getEntitlement?.().then(setEntitlement, () => setEntitlement(null));
  }, [isOnline]);
  if (!entitlement?.planRequired || entitlement.access !== 'read_only') return null;
  return (
    <View className="px-4 pb-2">
      <Message kind="caution">{t('mobile.readOnly')}</Message>
    </View>
  );
}
