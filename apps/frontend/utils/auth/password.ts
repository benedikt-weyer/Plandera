import { NETWORK_ERROR_MESSAGE } from '@/utils/api/api-error';

/** For new passwords; shorter ones from before keep working. The password also protects the encryption. */
export const MIN_PASSWORD_LENGTH = 10;

/** Errors of the backend layer that the interface shows in the user's language. */
export const WRONG_PASSWORD = 'The current password is wrong.';
export const UNSAVED_CHANGES = 'Some changes are not saved to the server yet. Go online and try again.';

type Translate = (key: string, params?: Record<string, string>) => string;

/** Why this can't be the new password, or null if it can. */
export function newPasswordProblem(t: Translate, password: string, repeated: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return t('recovery.passwordTooShort', { count: String(MIN_PASSWORD_LENGTH) });
  }
  return password === repeated ? null : t('recovery.passwordsDiffer');
}

export function passwordErrorText(t: Translate, error: string): string {
  if (error === WRONG_PASSWORD) return t('password.wrong');
  if (error === UNSAVED_CHANGES) return t('password.unsavedChanges');
  if (error === NETWORK_ERROR_MESSAGE) return t('password.noConnection');
  return error;
}
