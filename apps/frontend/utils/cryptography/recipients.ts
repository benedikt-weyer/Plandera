/**
 * Who a newly saved record is encrypted for, checked on the client.
 *
 * The server tells the client which principals the account has and their KEK
 * public keys (`linkedPrincipals`). Trusting that list blindly would let a
 * malicious or compromised server add a key of its own and read every record
 * saved afterwards. So:
 *
 * - The current principal's own key is derived here from its crypt key; if
 *   the server presents a different one, nothing is encrypted at all.
 * - When the owner is signed in, an api user is a recipient only if the
 *   owner's pin of its key verifies (see `computeApiUserPin`), which the
 *   server cannot forge.
 * - An api user signed in encrypts for itself and the owner. It has no way
 *   to verify the owner's key (the owner's key changes with the password,
 *   and nothing the api user holds can authenticate that), so there it is
 *   taken from the server.
 */
import type { CryptKey } from './encryption';
import { ownKekPublicKey, verifyApiUserPin } from './encryption';

export interface RecipientPrincipal {
  id: string;
  kind: 'user' | 'api_user';
  latestKekPublicKey: string;
  kekPinHex?: string | null;
}

export interface CurrentPrincipal {
  id: string;
  kind: 'user' | 'api_user';
}

export class UntrustedKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UntrustedKeyError';
  }
}

/** principal id -> KEK public key, for every principal a record may be encrypted for. */
export async function resolveVerifiedRecipients(
  cryptKey: CryptKey,
  currentPrincipal: CurrentPrincipal,
  linkedPrincipals: RecipientPrincipal[],
): Promise<Record<string, string>> {
  const ownKey = await ownKekPublicKey(cryptKey);
  const presentedOwn = linkedPrincipals.find((principal) => principal.id === currentPrincipal.id);
  if (presentedOwn && presentedOwn.latestKekPublicKey.trim().toLowerCase() !== ownKey) {
    throw new UntrustedKeyError(
      'The server presented an encryption key for your account that does not belong to your password. Nothing was saved. Sign in again.',
    );
  }

  const recipients: Record<string, string> = { [currentPrincipal.id]: ownKey };

  for (const principal of linkedPrincipals) {
    if (principal.id === currentPrincipal.id) continue;

    if (currentPrincipal.kind === 'user') {
      if (principal.kind !== 'api_user') continue;
      if (await verifyApiUserPin(cryptKey, principal.id, principal.latestKekPublicKey, principal.kekPinHex)) {
        recipients[principal.id] = principal.latestKekPublicKey.trim().toLowerCase();
      } else {
        console.warn(`[E2EE] Not encrypting for api user ${principal.id}: its key is not pinned by you.`);
      }
    } else if (principal.kind === 'user') {
      recipients[principal.id] = principal.latestKekPublicKey.trim().toLowerCase();
    }
  }

  return recipients;
}
