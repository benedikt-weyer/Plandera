'use client';

import { useEffect, useState } from 'react';
import { getBackend } from '@/utils/api/backend-interface';
import type { Entitlement } from '@/utils/api/types';
import { getAccountUrl, openAccountPages } from '@/utils/auth/account-pages';
import { useTranslation } from '@/utils/context/LanguageContext';
import { Button } from './ui/button';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Shows the trial and read-only state of the managed service. Without a plan
 * after the trial, records can be viewed, exported and deleted but not created
 * or changed (the backend enforces it; this only explains it). Hidden on
 * self-hosted installs, in local development and for paying accounts.
 */
export default function PlanBanner() {
  const { t } = useTranslation();
  const [entitlement, setEntitlement] = useState<Entitlement | null>(null);
  const [hasAccountPages, setHasAccountPages] = useState(false);

  useEffect(() => {
    const backend = getBackend();
    const load = () => {
      void backend.auth
        .getEntitlement?.()
        .then(setEntitlement)
        .catch(() => setEntitlement(null));
    };
    load();
    void getAccountUrl().then((url) => setHasAccountPages(!!url));
    const { data } = backend.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN') {
        load();
      } else if (event === 'SIGNED_OUT') {
        setEntitlement(null);
      }
    });
    return () => data?.subscription?.unsubscribe?.();
  }, []);

  if (!entitlement || !entitlement.planRequired || entitlement.active) {
    return null;
  }

  const readOnly = entitlement.access === 'read_only';
  // Never subscribed: the free trial at checkout is still open to them.
  const neverSubscribed = entitlement.status === 'none';
  const daysLeft = entitlement.trialEndsAt
    ? Math.max(0, Math.ceil((new Date(entitlement.trialEndsAt).getTime() - Date.now()) / DAY_MS))
    : 0;

  return (
    <div
      role="status"
      className={`flex w-full flex-wrap items-center justify-center gap-3 px-4 py-2 text-sm ${
        readOnly ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground'
      }`}
    >
      <span>
        {readOnly
          ? t(neverSubscribed ? 'plan.startTrial' : 'plan.readOnly')
          : t('plan.trialDaysLeft', { days: String(daysLeft) })}
      </span>
      {hasAccountPages && (
        <Button size="sm" variant={readOnly ? 'default' : 'outline'} onClick={() => void openAccountPages('/pricing')}>
          {t(readOnly && neverSubscribed ? 'plan.startTrialButton' : 'plan.choosePlan')}
        </Button>
      )}
    </div>
  );
}
