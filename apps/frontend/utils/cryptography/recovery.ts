/**
 * The recovery key: a second way to an account's crypt key when the password
 * is lost. It is 16 random bytes made in the browser, which the user sees as
 * 12 words (recovery-phrase.ts). Two independent keys come from it:
 *
 * - an auth key, which proves to the server that someone has the phrase (the
 *   server keeps its hash, like for the password);
 * - a seal key (AES-256-GCM) that locks a copy of the account's crypt key.
 *   The server stores the locked copy and cannot open it.
 *
 * The recovery key itself is stored too, locked with a key from the crypt
 * key. So a password change, which makes a new crypt key, can lock the new
 * one again without asking for the phrase, and the phrase can be shown again.
 * See apps/backend/src/auth/recovery.rs for the server's side.
 */
import { cryptKeyFromHex, cryptKeyToHex, type CryptKey } from './encryption';

export const RECOVERY_KEY_BYTES = 16;

const AUTH_INFO = 'plandera:recovery-auth-key:v1';
const CRYPT_KEY_SEAL_INFO = 'plandera:recovery-crypt-key-seal:v1';
const RECOVERY_KEY_SEAL_INFO = 'plandera:recovery-key-seal:v1';
const SEAL_VERSION = 'v1';

/** What the server stores about a recovery key (`RecoveryKeyEntry` in the backend). */
export interface RecoveryKeyMaterial {
  authKey: string;
  sealedCryptKey: string;
  sealedRecoveryKey: string;
}

async function hkdf(secret: Uint8Array, info: string): Promise<ArrayBuffer> {
  const material = await crypto.subtle.importKey('raw', secret as BufferSource, 'HKDF', false, ['deriveBits']);
  return crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode(info) },
    material,
    256,
  );
}

async function sealKey(secret: Uint8Array, info: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', await hkdf(secret, info), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function seal(plain: Uint8Array, secret: Uint8Array, info: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await sealKey(secret, info), plain as BufferSource);
  return [SEAL_VERSION, cryptKeyToHex(iv), cryptKeyToHex(new Uint8Array(sealed))].join('.');
}

/** Throws if the seal was made with another key or changed since. */
async function unseal(sealed: string, secret: Uint8Array, info: string): Promise<Uint8Array> {
  const [version, iv, ciphertext] = sealed.split('.');
  if (version !== SEAL_VERSION || !iv || !ciphertext) {
    throw new Error('This recovery key has a format this app does not know. Reload the page.');
  }
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: cryptKeyFromHex(iv) as BufferSource },
    await sealKey(secret, info),
    cryptKeyFromHex(ciphertext) as BufferSource,
  );
  return new Uint8Array(plain);
}

export function createRecoveryKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(RECOVERY_KEY_BYTES));
}

export async function deriveRecoveryAuthKey(recoveryKey: Uint8Array): Promise<string> {
  return cryptKeyToHex(new Uint8Array(await hkdf(recoveryKey, AUTH_INFO)));
}

export async function sealForRecovery(recoveryKey: Uint8Array, cryptKey: CryptKey): Promise<RecoveryKeyMaterial> {
  return {
    authKey: await deriveRecoveryAuthKey(recoveryKey),
    sealedCryptKey: await seal(cryptKey, recoveryKey, CRYPT_KEY_SEAL_INFO),
    sealedRecoveryKey: await seal(recoveryKey, cryptKey, RECOVERY_KEY_SEAL_INFO),
  };
}

export async function openSealedCryptKey(sealed: string, recoveryKey: Uint8Array): Promise<CryptKey> {
  return unseal(sealed, recoveryKey, CRYPT_KEY_SEAL_INFO);
}

export async function openSealedRecoveryKey(sealed: string, cryptKey: CryptKey): Promise<Uint8Array> {
  return unseal(sealed, cryptKey, RECOVERY_KEY_SEAL_INFO);
}
