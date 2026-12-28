'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { PasswordStep } from '@/components/auth/password-step';
import { RecoverySetup } from '@/components/auth/recovery-setup';
import { RecoveryWords } from '@/components/auth/recovery-words';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useRecoveryStore } from '@/stores/recovery-store';
import { getBackend } from '@/utils/api/backend-interface';
import { passwordErrorText } from '@/utils/auth/password';
import { useLanguage } from '@/utils/context/LanguageContext';
import { recoveryKeyToWords } from '@/utils/cryptography/recovery-phrase';

type Action = 'create' | 'show' | 'remove';

export function RecoverySection() {
  const { t, language } = useLanguage();
  const { status, load } = useRecoveryStore();
  const [action, setAction] = useState<Action | null>(null);
  const [words, setWords] = useState<string[] | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  // Unknown: offline, or signed in as an API user.
  if (status === undefined) {
    return null;
  }

  const close = () => {
    setAction(null);
    setWords(null);
  };

  const remove = async (password: string) => {
    const result = await getBackend().auth.removeRecoveryKey?.(password);
    if (!result || result.error) {
      toast.error(result?.error ? passwordErrorText(t, result.error) : t('recovery.saveFailed'));
      return;
    }
    toast.success(t('recovery.removed'));
    close();
    void load();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('recovery.title')}</CardTitle>
        <CardDescription>{t('recovery.description')}</CardDescription>
      </CardHeader>
      <CardContent className="max-w-lg space-y-4">
        <p className="text-sm">
          {status
            ? t('recovery.since', { date: new Date(status.createdAt).toLocaleDateString(language) })
            : t('recovery.none')}
        </p>

        {action === null && (
          <div className="flex flex-wrap gap-2">
            {status && (
              <Button variant="outline" onClick={() => setAction('show')}>
                {t('recovery.show')}
              </Button>
            )}
            <Button variant={status ? 'outline' : 'default'} onClick={() => setAction('create')}>
              {t(status ? 'recovery.replace' : 'recovery.create')}
            </Button>
            {status && (
              <Button variant="ghost" onClick={() => setAction('remove')}>
                {t('recovery.remove')}
              </Button>
            )}
          </div>
        )}

        {action === 'create' && (
          <>
            {status && <p className="text-sm">{t('recovery.replaceHint')}</p>}
            <RecoverySetup
              hideHeading
              onDone={() => {
                toast.success(t('recovery.saved'));
                close();
                void load();
              }}
            />
          </>
        )}
        {action === 'show' &&
          (words ? (
            <RecoveryWords words={words} />
          ) : (
            <PasswordStep onPassword={(_password, key) => (key ? setWords(recoveryKeyToWords(key)) : close())} />
          ))}
        {action === 'remove' && (
          <>
            <p className="text-sm">{t('recovery.removeHint')}</p>
            <PasswordStep onPassword={(password) => void remove(password)} />
          </>
        )}
        {action !== null && (
          <Button variant="ghost" onClick={close}>
            {t(words ? 'common.close' : 'common.cancel')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
