/**
 * Decrypted Backend Utility
 * Provides easy access to the decrypted backend interface
 */

import { DecryptedBackendInterface } from './decrypted-backend-interface';
import { DecryptedBackendImpl } from './decrypted-backend-impl';
import { getBackend } from './backend-interface';
import { cryptKeyToHex, getStoredCryptKey } from '../cryptography/encryption';
import type { CurrentPrincipal, RecipientPrincipal } from '../cryptography/recipients';

let decryptedBackendInstance: DecryptedBackendInterface | null = null;
/** The crypt key and session the instance was built for. */
let decryptedBackendInstanceFor: string | null = null;

/**
 * Get or create the decrypted backend interface instance
 * @returns DecryptedBackendInterface instance
 * @throws Error if the local crypt key or session is not available
 */
export function getDecryptedBackend(): DecryptedBackendInterface {
  const cryptKey = getStoredCryptKey();
  if (!cryptKey) {
    throw new Error('Encryption key not available. User must be logged in.');
  }

  // Rebuilt whenever the key or the session changes (another account signed
  // in, the password changed), so it never encrypts with a stale key.
  const builtFor = `${cryptKeyToHex(cryptKey)}:${readStoredSessionRaw() ?? ''}`;
  if (decryptedBackendInstance && decryptedBackendInstanceFor === builtFor) {
    return decryptedBackendInstance;
  }

  const backend = getBackend();
  decryptedBackendInstance = new DecryptedBackendImpl(backend, cryptKey, readPrincipalsFromStoredSession());
  decryptedBackendInstanceFor = builtFor;

  return decryptedBackendInstance;
}

/**
 * The signed-in principal and every principal of the account, as the server
 * reported them at sign-in (`linkedPrincipals` includes the current one).
 * DecryptedBackendImpl checks these keys before it encrypts anything for
 * them (see utils/cryptography/recipients.ts).
 */
function readStoredSessionRaw(): string | null {
  try {
    return localStorage.getItem('auth_session');
  } catch {
    return null;
  }
}

function readPrincipalsFromStoredSession(): {
  current: CurrentPrincipal;
  linked: RecipientPrincipal[];
  ownerUserId?: string;
} | null {
  try {
    const raw = readStoredSessionRaw();
    if (!raw) {
      return null;
    }
    const session = JSON.parse(raw);
    if (!session.currentPrincipal?.id) {
      return null;
    }
    return {
      ownerUserId: session.user?.id,
      current: { id: session.currentPrincipal.id, kind: session.currentPrincipal.kind },
      linked: (session.linkedPrincipals ?? []).map((linked: RecipientPrincipal) => ({
        id: linked.id,
        kind: linked.kind,
        latestKekPublicKey: linked.latestKekPublicKey,
        kekPinHex: linked.kekPinHex ?? null,
      })),
    };
  } catch {
    return null;
  }
}

/**
 * Clear the decrypted backend instance (useful for logout, or after linking
 * a new API user so the next record save wraps a DEK for it too).
 */
export function clearDecryptedBackend(): void {
  decryptedBackendInstance = null;
  decryptedBackendInstanceFor = null;
}

/**
 * Default export for convenience
 */
export const decryptedBackend = {
  get: () => getDecryptedBackend(),
};
