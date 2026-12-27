'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, UserX } from 'lucide-react';
import { deleteAccount } from '@/app/settings/api';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getBackend } from '@/utils/api/backend-interface';
import { getAccountUrl, openAccountPages } from '@/utils/auth/account-pages';
import { useTranslation } from '@/utils/context/LanguageContext';

/**
 * Deletes the account itself. With account pages (the managed service) it opens
 * them instead, because only they can end a running subscription.
 */
export function DeleteAccountSection() {
  const { t } = useTranslation();
  const [email, setEmail] = useState<string | null>(null);
  /** undefined while the runtime config is loading. */
  const [accountUrl, setAccountUrl] = useState<string | null | undefined>(undefined);
  const [typedEmail, setTypedEmail] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getAccountUrl().then(setAccountUrl);
    void getBackend().auth.getSession().then(({ data }) => setEmail(data.session?.user.email ?? null));
  }, []);

  const confirmed = !!email && typedEmail.trim().toLowerCase() === email.toLowerCase();

  const handleDelete = async () => {
    if (!confirmed) {
      return;
    }
    setIsDeleting(true);
    setError(null);
    try {
      await deleteAccount();
      window.location.href = '/';
    } catch (err) {
      console.error('Deleting the account failed:', err);
      setError(t('settings.failedToDeleteAccount'));
      setIsDeleting(false);
    }
  };

  return (
    <div className="border border-red-200 rounded-lg p-6 space-y-4 bg-red-50">
      <div className="flex items-start gap-3">
        <AlertTriangle className="h-6 w-6 text-red-600 flex-shrink-0 mt-0.5" />
        <div className="space-y-2">
          <h3 className="font-medium text-red-900">{t('settings.deleteAccount')}</h3>
          <p className="text-sm text-red-700">{t('settings.deleteAccountDesc')}</p>
          {accountUrl && <p className="text-sm text-red-700">{t('settings.deleteAccountOnAccountPages')}</p>}
        </div>
      </div>

      {accountUrl ? (
        <Button
          variant="destructive"
          className="w-full"
          onClick={() => void openAccountPages('/profile?section=delete-account')}
        >
          <UserX className="h-4 w-4 mr-2" />
          {t('settings.deleteAccountOpen')}
        </Button>
      ) : (
        <AlertDialog
          onOpenChange={() => {
            setTypedEmail('');
            setError(null);
          }}
        >
          <AlertDialogTrigger asChild>
            <Button variant="destructive" className="w-full" disabled={accountUrl === undefined || !email}>
              <UserX className="h-4 w-4 mr-2" />
              {t('settings.deleteAccount')}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('settings.deleteAccount')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('settings.deleteAccountDesc')} {t('settings.cannotBeUndone')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="space-y-2">
              <Label htmlFor="delete-account-email">{t('settings.typeToConfirm', { text: email ?? '' })}</Label>
              <Input
                id="delete-account-email"
                type="email"
                autoComplete="off"
                value={typedEmail}
                onChange={(event) => setTypedEmail(event.target.value)}
              />
              {error && (
                <p role="alert" className="text-sm text-red-600">
                  {error}
                </p>
              )}
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isDeleting}>{t('common.cancel')}</AlertDialogCancel>
              {/* A plain button: AlertDialogAction would close the dialog and hide an error. */}
              <Button variant="destructive" onClick={handleDelete} disabled={!confirmed || isDeleting}>
                {isDeleting ? t('settings.deleting') : t('settings.deleteAccount')}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
