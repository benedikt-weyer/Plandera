'use client';

import { useMemo, useState, type FormEvent } from 'react';

import { PasswordStep } from '@/components/auth/password-step';
import { RecoveryWords } from '@/components/auth/recovery-words';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getBackend } from '@/utils/api/backend-interface';
import { passwordErrorText } from '@/utils/auth/password';
import { useTranslation } from '@/utils/context/LanguageContext';
import { createRecoveryKey } from '@/utils/cryptography/recovery';
import { recoveryKeyToWords, RECOVERY_PHRASE_WORDS } from '@/utils/cryptography/recovery-phrase';

const WORDS_TO_CHECK = 3;

/** Which words to ask for, as indexes in ascending order. */
function pickPositions(): number[] {
  const positions = Array.from({ length: RECOVERY_PHRASE_WORDS }, (_, index) => index);
  for (let i = positions.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  return positions.slice(0, WORDS_TO_CHECK).sort((a, b) => a - b);
}

interface RecoverySetupProps {
  /** The account's password if it was just entered (sign-up, recovery); otherwise it is asked for first. */
  readonly password?: string;
  readonly hideHeading?: boolean;
  readonly onDone: () => void;
  /** Offers to do it later. */
  readonly onSkip?: () => void;
}

/**
 * Makes a recovery phrase: shows the words, checks that they were written
 * down, and only then saves it. Until then an earlier phrase stays valid.
 */
export function RecoverySetup({ password: knownPassword, hideHeading, onDone, onSkip }: RecoverySetupProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState(knownPassword ?? null);
  const [recoveryKey] = useState(createRecoveryKey);
  const words = useMemo(() => recoveryKeyToWords(recoveryKey), [recoveryKey]);
  const [positions, setPositions] = useState<number[] | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!positions || password === null) return;
    if (positions.some((position, index) => answers[index]?.trim().toLowerCase() !== words[position])) {
      setError(t('recovery.wordsDoNotMatch'));
      return;
    }
    setSaving(true);
    setError(null);
    const result = await getBackend().auth.setRecoveryKey?.(password, recoveryKey);
    setSaving(false);
    if (!result || result.error) {
      setError(result?.error ? passwordErrorText(t, result.error) : t('recovery.saveFailed'));
      return;
    }
    onDone();
  };

  if (password === null) {
    return <PasswordStep onPassword={setPassword} />;
  }

  return (
    <div className="flex w-full max-w-lg flex-col gap-4">
      {!hideHeading && (
        <>
          <h1 className="text-2xl font-medium">{t('recovery.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('recovery.description')}</p>
        </>
      )}

      {positions === null ? (
        <>
          <p className="text-sm">{t('recovery.writeDown')}</p>
          <RecoveryWords words={words} />
          <p className="text-sm text-muted-foreground">{t('recovery.onlyPlandera')}</p>
          <Button
            type="button"
            onClick={() => {
              setPositions(pickPositions());
              setAnswers([]);
              setError(null);
            }}
          >
            {t('recovery.written')}
          </Button>
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={save} autoComplete="off">
          <p className="text-sm">{t('recovery.check')}</p>
          {positions.map((position, index) => (
            <div key={position} className="space-y-1.5">
              <Label htmlFor={`recovery-word-${position}`}>
                {t('recovery.wordNumber', { number: String(position + 1) })}
              </Label>
              <Input
                id={`recovery-word-${position}`}
                autoFocus={index === 0}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={answers[index] ?? ''}
                onChange={(event) => {
                  const next = [...answers];
                  next[index] = event.target.value;
                  setAnswers(next);
                }}
              />
            </div>
          ))}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => setPositions(null)} disabled={saving}>
              {t('recovery.showWords')}
            </Button>
            <Button type="submit" className="flex-1" disabled={saving}>
              {t(saving ? 'common.saving' : 'recovery.finish')}
            </Button>
          </div>
        </form>
      )}

      {onSkip && (
        <Button type="button" variant="ghost" onClick={onSkip} disabled={saving}>
          {t('recovery.later')}
        </Button>
      )}
    </div>
  );
}
