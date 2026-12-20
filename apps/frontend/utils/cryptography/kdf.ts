/**
 * Versioned password hashing: how the browser turns an account's password
 * into its crypt key. The backend stores each account's version
 * (`auth.users.kdf_version`) and hands it out with the salt.
 *
 * - Version 1 is what @e2ee-lib/e2ee-auth's deriveCredentials does:
 *   Argon2id with libsodium's INTERACTIVE preset (2 passes, 64 MiB). Every
 *   account made before versions existed uses it.
 * - Version 2: Argon2id, 4 passes over 128 MiB, about three times the work
 *   per password guess. 256 MiB would be stronger still, but is more memory
 *   than phones reliably give a page.
 *
 * Everything after the crypt key (auth key, ML-KEM key pair) is derived the
 * same way for every version, by the library; only the password hash
 * changes. New accounts and every password change use LATEST_KDF_VERSION,
 * and an older account moves to it at sign-in (RustBackendImpl.upgradeKdf).
 *
 * Mirrored in plandera-webpage (src/lib/kdf.ts); keep the two in step.
 */
import sodium from 'libsodium-wrappers-sumo';
import {
  deriveApiTokenCredentials,
  deriveCredentials as deriveVersion1Credentials,
  normalizeEmail,
  type DerivedCredentials,
} from '@e2ee-lib/e2ee-auth/web';

interface KdfParameters {
  opsLimit: number;
  memLimitBytes: number;
}

const KDF_PARAMETERS: Record<number, KdfParameters> = {
  2: { opsLimit: 4, memLimitBytes: 128 * 1024 * 1024 },
};

export const LATEST_KDF_VERSION = 2;

const CRYPT_KEY_BYTES = 64;
const SALT_BYTES = 16;

function hexToBytes(hex: string): Uint8Array {
  const normalized = hex.trim().toLowerCase();
  if (normalized.length !== SALT_BYTES * 2 || !/^[0-9a-f]*$/.test(normalized)) {
    throw new Error('Unable to use the stored password salt.');
  }
  return Uint8Array.from(normalized.match(/../g)!, (byte) => Number.parseInt(byte, 16));
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The account's keys from its password, with the account's KDF version. */
export async function deriveAccountCredentials(
  email: string,
  password: string,
  saltHex: string,
  kdfVersion: number,
): Promise<DerivedCredentials> {
  if (kdfVersion === 1) {
    return deriveVersion1Credentials(email, password, saltHex);
  }
  const parameters = KDF_PARAMETERS[kdfVersion];
  if (!parameters) {
    throw new Error(`This account uses password settings (version ${kdfVersion}) this app does not know. Reload the page.`);
  }

  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail.includes('@')) {
    throw new Error('Enter a valid email address.');
  }
  if (!password.trim()) {
    throw new Error('Enter a password.');
  }

  await sodium.ready;
  const cryptKey = sodium.crypto_pwhash(
    CRYPT_KEY_BYTES,
    password,
    hexToBytes(saltHex),
    parameters.opsLimit,
    parameters.memLimitBytes,
    sodium.crypto_pwhash_ALG_ARGON2ID13,
  );
  // The rest is the library's derivation from a 64-byte crypt key, the same
  // for every version (deriveApiTokenCredentials does exactly that).
  const { authKey } = await deriveApiTokenCredentials(bytesToHex(cryptKey));
  return { authKey, cryptKey, email: normalizedEmail };
}
