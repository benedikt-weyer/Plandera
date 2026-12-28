'use client';

import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getBackend } from '@/utils/api/backend-interface';
import { passwordErrorText } from '@/utils/auth/password';
import { useTranslation } from '@/utils/context/LanguageContext';

interface PasswordStepProps {
  /** Called with the right password, and with the account's recovery key if it has one. */
  readonly onPassword: (password: string, recoveryKey: Uint8Array | null) => void;
}

/** Asks for the password before anything about the recovery phrase is shown or changed. */
export function PasswordStep({ onPassword }: PasswordStepProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const check = async (event: FormEvent) => {
    event.preventDefault();
    setChecking(true);
    setError(null);
    const result = await getBackend().auth.revealRecoveryKey?.(password);
    setChecking(false);
    if (!result || result.error) {
      setError(result?.error ? passwordErrorText(t, result.error) : t('recovery.saveFailed'));
      return;
    }
    onPassword(password, result.recoveryKey);
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={check}>
      <div className="space-y-1.5">
        <Label htmlFor="recovery-password">{t('recovery.enterPassword')}</Label>
        <Input
          id="recovery-password"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={!password || checking}>
        {t(checking ? 'recovery.checking' : 'common.continue')}
      </Button>
    </form>
  );
}
