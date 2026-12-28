'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

import { RecoverySetup } from '@/components/auth/recovery-setup';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useRecoveryStore } from '@/stores/recovery-store';
import { getBackend } from '@/utils/api/backend-interface';
import { useTranslation } from '@/utils/context/LanguageContext';

/** These pages are about the password themselves. */
const HIDDEN_ON = ['/sign-in', '/sign-up', '/forgot-password'];

/** Asks for a recovery phrase as long as the account has none: without it, a lost password means lost data. */
export default function RecoveryNotice() {
  const { t } = useTranslation();
  const pathname = usePathname();
  const { status, load, clear } = useRecoveryStore();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void load();
    const { data } = getBackend().auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN') {
        void load();
      } else if (event === 'SIGNED_OUT') {
        clear();
      }
    });
    return () => data?.subscription?.unsubscribe?.();
  }, [load, clear]);

  if (status !== null || HIDDEN_ON.includes(pathname)) {
    return null;
  }

  return (
    <>
      <div
        role="status"
        className="flex w-full flex-wrap items-center justify-center gap-3 bg-muted px-4 py-2 text-sm text-muted-foreground"
      >
        <span>{t('recovery.notice')}</span>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          {t('recovery.create')}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* A click beside the dialog must not throw away words someone is writing down. */}
        <DialogContent className="max-h-[90dvh] overflow-y-auto" onInteractOutside={(event) => event.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{t('recovery.title')}</DialogTitle>
            <DialogDescription>{t('recovery.description')}</DialogDescription>
          </DialogHeader>
          <RecoverySetup
            hideHeading
            onDone={() => {
              setOpen(false);
              void load();
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
