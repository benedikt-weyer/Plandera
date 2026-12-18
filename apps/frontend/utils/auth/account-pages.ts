import { getBackend } from '@/utils/api/backend-interface';
import { cryptKeyToHex, getStoredCryptKey } from '@/utils/cryptography/encryption';
import { buildHandoverUrl, sealCryptKey } from './handover';

let accountUrlPromise: Promise<string | null> | null = null;

/** The account pages' base URL from the runtime config, or null if not configured. */
export function getAccountUrl(): Promise<string | null> {
  accountUrlPromise ??= fetch('/api/config')
    .then((res) => res.json())
    .then((config: { accountUrl?: string | null }) => config.accountUrl ?? null)
    .catch(() => null);
  return accountUrlPromise;
}

/**
 * Opens the account and billing pages, signed in as the current user: hands
 * the session and the sealed crypt key over (see handover.ts). If that is not
 * possible, the account pages' own login opens instead.
 */
export async function openAccountPages(): Promise<void> {
  const accountUrl = await getAccountUrl();
  if (!accountUrl) {
    return;
  }

  try {
    const backend = getBackend();
    const cryptKey = getStoredCryptKey();
    if (!backend.auth.createHandover || !cryptKey) {
      throw new Error('No session to hand over');
    }
    const sealed = await sealCryptKey(cryptKeyToHex(cryptKey));
    const { code } = await backend.auth.createHandover(sealed.payload);
    window.location.href = buildHandoverUrl(accountUrl, code, sealed.key);
  } catch (error) {
    console.warn('[account] Session handover failed, opening the login instead:', error);
    window.location.href = `${accountUrl.replace(/\/+$/, '')}/login`;
  }
}
