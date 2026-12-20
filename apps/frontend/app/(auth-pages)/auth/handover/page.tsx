'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Loader2, UserCheck } from 'lucide-react';
import { getBackend } from '@/utils/api/backend-interface';
import { cryptKeyFromHex } from '@/utils/cryptography/encryption';
import { openCryptKey, takeHandoverFragment } from '@/utils/auth/handover';
import { useTranslation } from '@/utils/context/LanguageContext';

/**
 * Lands a session handed over from the account pages (plandera.com): the
 * one-time code and the key for the sealed crypt key arrive in the URL
 * fragment, which never reaches a server. See utils/auth/handover.ts.
 *
 * Unless this browser is already signed in to the same account, it asks
 * "Continue as <email>?" first: a sign-in link can be made by anyone for
 * their own account, and opening one unawares would put you in theirs.
 */
export default function HandoverPage() {
  const router = useRouter();
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [confirmEmail, setConfirmEmail] = useState<string | null>(null);
  const answer = useRef<((accepted: boolean) => void) | null>(null);
  const started = useRef(false);

  useEffect(() => {
    // The code works once; React's dev double-run must not spend it twice.
    if (started.current) {
      return;
    }
    started.current = true;

    void (async () => {
      const fragment = takeHandoverFragment();
      const backend = getBackend();
      if (!fragment || !fragment.key || !backend.auth.signInWithHandover) {
        setError('This sign-in link is incomplete. Please sign in with your password.');
        return;
      }
      const { key } = fragment;
      const result = await backend.auth.signInWithHandover(
        fragment.code,
        async (payload) => cryptKeyFromHex(await openCryptKey(payload, key)),
        (email) =>
          new Promise<boolean>((resolve) => {
            answer.current = resolve;
            setConfirmEmail(email);
          }),
      );
      setConfirmEmail(null);
      if (result.error === 'cancelled') {
        router.replace('/');
        return;
      }
      if (result.error) {
        setError(result.error);
        return;
      }
      window.location.replace('/');
    })();
  }, [router]);

  const respond = (accepted: boolean) => {
    answer.current?.(accepted);
    answer.current = null;
  };

  if (error) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center p-4">
        <div className="w-full max-w-md rounded-lg border border-destructive/50 bg-card p-8 text-center shadow-lg">
          <div className="mb-4 flex justify-center">
            <div className="rounded-full bg-destructive/10 p-3">
              <AlertCircle className="h-8 w-8 text-destructive" />
            </div>
          </div>
          <h1 className="mb-2 text-2xl font-bold text-foreground">{t('auth.handoverFailed')}</h1>
          <p className="mb-6 text-muted-foreground">{error}</p>
          <button
            onClick={() => router.push('/sign-in')}
            className="rounded-md bg-primary px-6 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            {t('auth.backToSignIn')}
          </button>
        </div>
      </div>
    );
  }

  if (confirmEmail) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center p-4">
        <div className="w-full max-w-md rounded-lg border bg-card p-8 text-center shadow-lg">
          <div className="mb-4 flex justify-center">
            <div className="rounded-full bg-primary/10 p-3">
              <UserCheck className="h-8 w-8 text-primary" />
            </div>
          </div>
          <h1 className="mb-2 text-2xl font-bold text-foreground">{t('auth.handoverConfirmTitle')}</h1>
          <p className="mb-2 break-all font-medium text-foreground">{confirmEmail}</p>
          <p className="mb-6 text-sm text-muted-foreground">{t('auth.handoverConfirmHint')}</p>
          <div className="flex justify-center gap-3">
            <button
              onClick={() => respond(false)}
              className="rounded-md border px-6 py-2 text-sm font-medium transition-colors hover:bg-muted"
            >
              {t('auth.handoverCancel')}
            </button>
            <button
              onClick={() => respond(true)}
              className="rounded-md bg-primary px-6 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              {t('auth.handoverContinue')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-4">
      <div className="w-full max-w-md rounded-lg border bg-card p-8 text-center shadow-lg">
        <div className="mb-6 flex justify-center">
          <Loader2 className="h-12 w-12 animate-spin text-primary" />
        </div>
        <h1 className="text-2xl font-bold text-foreground">{t('auth.handoverSigningIn')}</h1>
      </div>
    </div>
  );
}
