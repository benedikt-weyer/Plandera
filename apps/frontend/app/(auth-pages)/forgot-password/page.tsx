'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';

import { RecoveryPhraseInput } from '@/components/auth/recovery-phrase-input';
import { RecoverySetup } from '@/components/auth/recovery-setup';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getBackend } from '@/utils/api/backend-interface';
import { MIN_PASSWORD_LENGTH, newPasswordProblem, passwordErrorText } from '@/utils/auth/password';
import { useTranslation } from '@/utils/context/LanguageContext';
import { splitRecoveryPhrase, wordsToRecoveryKey } from '@/utils/cryptography/recovery-phrase';

/** A new password with the recovery phrase. Afterwards it offers a new phrase; the old one works until then. */
export default function ForgotPassword() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [phrase, setPhrase] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recovered, setRecovered] = useState(false);

  // A full navigation, as on sign-in: the app starts with the new session.
  const openApp = () => {
    window.location.href = '/';
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const recoveryKey = wordsToRecoveryKey(splitRecoveryPhrase(phrase));
    if (!recoveryKey) {
      setError(t('recovery.invalidPhrase'));
      return;
    }
    const problem = newPasswordProblem(t, password, confirmation);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await getBackend().auth.recoverAccount?.({ email, recoveryKey, newPassword: password });
    setBusy(false);
    if (!result || result.error) {
      const reason = result?.error ? passwordErrorText(t, result.error) : t('recovery.saveFailed');
      setError(result?.notRecognized ? t('recovery.notRecognized') : reason);
      return;
    }
    setRecovered(true);
  };

  if (recovered) {
    return (
      <div className="flex w-full max-w-lg flex-col gap-6 px-4">
        <p role="status" className="border-l-2 border-foreground px-4 text-sm">
          {t('recovery.recovered')}
        </p>
        <RecoverySetup password={password} onDone={openApp} onSkip={openApp} />
      </div>
    );
  }

  return (
    <form className="flex w-full max-w-md flex-col gap-4 px-4" onSubmit={submit}>
      <h1 className="text-2xl font-medium">{t('recovery.forgotTitle')}</h1>
      <p className="text-sm text-muted-foreground">{t('recovery.forgotDescription')}</p>

      <div className="space-y-1.5">
        <Label htmlFor="recovery-email">{t('auth.email')}</Label>
        <Input
          id="recovery-email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="recovery-phrase">{t('recovery.title')}</Label>
        <RecoveryPhraseInput id="recovery-phrase" value={phrase} onChange={setPhrase} />
        <p className="text-sm text-muted-foreground">{t('recovery.noWalletPhrase')}</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="recovery-new-password">{t('recovery.newPassword')}</Label>
        <Input
          id="recovery-new-password"
          type="password"
          autoComplete="new-password"
          required
          placeholder={t('password.minLength', { count: String(MIN_PASSWORD_LENGTH) })}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="recovery-confirm-password">{t('recovery.repeatPassword')}</Label>
        <Input
          id="recovery-confirm-password"
          type="password"
          autoComplete="new-password"
          required
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        {t(busy ? 'recovery.recovering' : 'recovery.setNewPassword')}
      </Button>
      <p className="text-sm text-muted-foreground">{t('recovery.noPhrase')}</p>
      <Link className="text-sm underline" href="/sign-in">
        {t('auth.backToSignIn')}
      </Link>
    </form>
  );
}
