'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getBackend } from '@/utils/api/backend-interface';
import { MIN_PASSWORD_LENGTH, newPasswordProblem, passwordErrorText } from '@/utils/auth/password';
import { useTranslation } from '@/utils/context/LanguageContext';

const EMPTY = { current: '', next: '', repeated: '' };

export function PasswordSection() {
  const { t } = useTranslation();
  /** Null while unknown and for API users, whose password the owner sets. */
  const [email, setEmail] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void getBackend()
      .auth.getSession()
      .then(({ data }) => {
        if (data.session?.currentPrincipal.kind === 'user') setEmail(data.session.user.email);
      });
  }, []);

  if (!email) {
    return null;
  }

  const close = () => {
    setOpen(false);
    setValues(EMPTY);
    setError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problem = newPasswordProblem(t, values.next, values.repeated);
    setError(problem);
    if (problem) return;

    setSaving(true);
    const result = await getBackend().auth.updatePassword({ currentPassword: values.current, password: values.next });
    setSaving(false);
    if (result.error) {
      setError(passwordErrorText(t, result.error));
      return;
    }
    toast.success(t('password.changed'));
    close();
  };

  const field = (name: keyof typeof EMPTY, id: string, label: string, placeholder?: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="password"
        autoComplete={name === 'current' ? 'current-password' : 'new-password'}
        required
        autoFocus={name === 'current'}
        placeholder={placeholder}
        value={values[name]}
        onChange={(event) => setValues({ ...values, [name]: event.target.value })}
      />
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('password.title')}</CardTitle>
        <CardDescription>{t('password.description')}</CardDescription>
      </CardHeader>
      <CardContent className="max-w-lg">
        {open ? (
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <p className="text-sm">{t('password.exportHint')}</p>
            {/* Tells password managers which entry to update. */}
            <input type="text" autoComplete="username" value={email} readOnly hidden />
            {field('current', 'password-current', t('password.current'))}
            {field(
              'next',
              'password-new',
              t('recovery.newPassword'),
              t('password.minLength', { count: String(MIN_PASSWORD_LENGTH) }),
            )}
            {field('repeated', 'password-repeat', t('recovery.repeatPassword'))}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={saving}>
                {t(saving ? 'password.changing' : 'password.change')}
              </Button>
              <Button type="button" variant="ghost" disabled={saving} onClick={close}>
                {t('common.cancel')}
              </Button>
            </div>
          </form>
        ) : (
          <Button variant="outline" onClick={() => setOpen(true)}>
            {t('password.change')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
