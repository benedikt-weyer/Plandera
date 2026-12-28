/**
 * Client-side E2EE primitives, backed by the published `@e2ee-lib/e2ee-auth`
 * + `@e2ee-lib/oqs-kek` packages (password-derived credentials, per-record
 * DEKs wrapped with ML-KEM-768 so multiple principals — the owner and any
 * API users — can each be granted their own access to a record).
 */
import {
  createApiToken,
  createPasswordSalt,
  decryptStringWithAsymmetricKek,
  deriveApiTokenCredentials,
  deriveCredentials as e2eeDeriveCredentials,
  deriveKekKeyPair,
  encryptStringWithAsymmetricKeks,
  normalizeEmail,
  rewrapAsymmetricEncryptedDek,
} from '@e2ee-lib/e2ee-auth/web';
import type {
  CryptKey,
  DerivedApiTokenCredentials,
  DerivedCredentials,
  EncryptedPayload,
  KekAsymmetricDekEncryptedPayload,
  KekAsymmetricWrappedPayload,
  KekKeyPair,
} from '@e2ee-lib/e2ee-auth/web';

export type {
  CryptKey,
  DerivedApiTokenCredentials,
  DerivedCredentials,
  EncryptedPayload,
  KekAsymmetricDekEncryptedPayload,
  KekAsymmetricWrappedPayload,
  KekKeyPair,
};

export { createApiToken, createPasswordSalt, deriveApiTokenCredentials, deriveKekKeyPair, normalizeEmail };

export async function deriveCredentials(email: string, password: string, saltHex: string): Promise<DerivedCredentials> {
  return e2eeDeriveCredentials(email, password, saltHex);
}

// --- hex <-> CryptKey -------------------------------------------------

export function cryptKeyToHex(key: CryptKey): string {
  return Array.from(key, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function cryptKeyFromHex(hex: string): CryptKey {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

// --- per-record DEK payload for one or more recipients -----------------

/** The shape a resource handler on the backend expects for one recipient's wrap
 * (field names match the Rust `WrappedDekPayload` struct's wire format exactly —
 * it is never camelCase-renamed, even when nested in a camelCase auth request). */
export type WrappedDekPayload = {
  user_id: string;
  kek_public_key: string;
  algorithm: string;
  kem_ciphertext_hex: string;
  wrapped_dek_hex: string;
  nonce_hex: string;
  version: number;
};

export type EncryptedRecordPayload = {
  algorithm: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  wrapped_deks: WrappedDekPayload[];
};

/**
 * Encrypts `data` under a fresh DEK and wraps that DEK once per recipient in
 * `recipients` (principal id -> kek public key) — normally just the current
 * principal, or the current principal plus any linked API users.
 */
export async function encryptJsonForRecipients(
  data: unknown,
  recipients: Record<string, string>,
): Promise<EncryptedRecordPayload> {
  const kekIdToUserId = new Map<string, string>();
  for (const [userId, kekPublicKey] of Object.entries(recipients)) {
    kekIdToUserId.set(kekPublicKey.trim().toLowerCase(), userId);
  }

  const { encryptedDeks, encryptedPayload } = await encryptStringWithAsymmetricKeks(
    JSON.stringify(data),
    Object.values(recipients),
  );

  const wrappedDeks: WrappedDekPayload[] = encryptedDeks.map((wrapped) => {
    const userId = kekIdToUserId.get(wrapped.kekPublicKey);
    if (!userId) {
      throw new Error('Unable to map a wrapped DEK back to its recipient.');
    }
    return toWrappedDekPayload(userId, wrapped);
  });

  return {
    algorithm: encryptedPayload.algorithm,
    ciphertext_hex: encryptedPayload.ciphertextHex,
    nonce_hex: encryptedPayload.nonceHex,
    version: encryptedPayload.version,
    wrapped_deks: wrappedDeks,
  };
}

/** Convenience wrapper for the common case of a single recipient. */
export async function encryptJsonForRecipient(
  data: unknown,
  userId: string,
  kekPublicKey: string,
): Promise<EncryptedRecordPayload> {
  return encryptJsonForRecipients(data, { [userId]: kekPublicKey });
}

/**
 * Decrypts a record given its ciphertext fields and this principal's own
 * wrapped DEK (as returned by the backend), using this principal's cryptKey.
 */
export type RecordCiphertext = { algorithm: string; ciphertext_hex: string; nonce_hex: string; version: number };

function toLibraryPayload(record: RecordCiphertext, wrappedDek: WrappedDekPayload): KekAsymmetricDekEncryptedPayload {
  return {
    encryptedDek: {
      algorithm: wrappedDek.algorithm as KekAsymmetricWrappedPayload['algorithm'],
      kemCiphertextHex: wrappedDek.kem_ciphertext_hex,
      kekPublicKey: wrappedDek.kek_public_key,
      nonceHex: wrappedDek.nonce_hex,
      version: wrappedDek.version as KekAsymmetricWrappedPayload['version'],
      wrappedDekHex: wrappedDek.wrapped_dek_hex,
    },
    encryptedPayload: {
      algorithm: record.algorithm as EncryptedPayload['algorithm'],
      ciphertextHex: record.ciphertext_hex,
      nonceHex: record.nonce_hex,
      version: record.version as EncryptedPayload['version'],
    },
  };
}

export async function decryptJsonWithWrappedDek<T>(
  record: RecordCiphertext,
  wrappedDek: WrappedDekPayload,
  cryptKey: CryptKey,
): Promise<T> {
  const json = await decryptStringWithAsymmetricKek(toLibraryPayload(record, wrappedDek), cryptKey);
  return JSON.parse(json) as T;
}

// --- records bound to where they belong ----------------------------------
// A record's plaintext names its table and id ({ v: 2, t, r, d }), inside the
// authenticated ciphertext. A server that moves a record's ciphertext and key
// to another record (or table) is caught on decryption. Records written
// before this existed have no envelope and are read as before; they get one
// the next time they are saved.

export interface RecordBinding {
  table: string;
  id: string;
}

export class RecordBindingError extends Error {
  constructor(binding: RecordBinding) {
    super(`The encrypted data served for ${binding.table}/${binding.id} belongs to another record.`);
    this.name = 'RecordBindingError';
  }
}

const RECORD_ENVELOPE_VERSION = 2;

type RecordEnvelope = { v: typeof RECORD_ENVELOPE_VERSION; t: string; r: string; d: unknown };

function isRecordEnvelope(value: unknown): value is RecordEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const envelope = value as Record<string, unknown>;
  return (
    keys.length === 4 &&
    envelope.v === RECORD_ENVELOPE_VERSION &&
    typeof envelope.t === 'string' &&
    typeof envelope.r === 'string' &&
    'd' in envelope
  );
}

export async function encryptRecordForRecipients(
  data: unknown,
  recipients: Record<string, string>,
  binding: RecordBinding,
): Promise<EncryptedRecordPayload> {
  const envelope: RecordEnvelope = {
    v: RECORD_ENVELOPE_VERSION,
    t: binding.table,
    r: binding.id.toLowerCase(),
    d: data,
  };
  return encryptJsonForRecipients(envelope, recipients);
}

export async function decryptRecord<T>(
  record: RecordCiphertext,
  wrappedDek: WrappedDekPayload,
  cryptKey: CryptKey,
  binding: RecordBinding,
): Promise<T> {
  const value = await decryptJsonWithWrappedDek<unknown>(record, wrappedDek, cryptKey);
  if (!isRecordEnvelope(value)) {
    return value as T;
  }
  if (value.t !== binding.table || value.r !== binding.id.toLowerCase()) {
    throw new RecordBindingError(binding);
  }
  return value.d as T;
}

/** Re-wraps an existing wrapped DEK for a newly-linked recipient (e.g. provisioning an API user). */
export async function rewrapDekForRecipient(
  record: RecordCiphertext,
  wrappedDek: WrappedDekPayload,
  cryptKey: CryptKey,
  recipientUserId: string,
  recipientKekPublicKey: string,
): Promise<WrappedDekPayload> {
  const rewrapped = await rewrapAsymmetricEncryptedDek(
    toLibraryPayload(record, wrappedDek),
    cryptKey,
    recipientKekPublicKey,
  );
  return toWrappedDekPayload(recipientUserId, rewrapped);
}

/**
 * Re-wraps a wrapped DEK on its own, without the record it belongs to (the
 * record's ciphertext is not needed to unwrap a DEK): what a password change
 * does with every key of the account.
 */
export async function rewrapWrappedDek(
  wrappedDek: WrappedDekPayload,
  cryptKey: CryptKey,
  recipientUserId: string,
  recipientKekPublicKey: string,
): Promise<WrappedDekPayload> {
  const unusedRecord: RecordCiphertext = { algorithm: 'xsalsa20-poly1305', ciphertext_hex: '', nonce_hex: '', version: 1 };
  return rewrapDekForRecipient(unusedRecord, wrappedDek, cryptKey, recipientUserId, recipientKekPublicKey);
}

// --- pins of api-user keys -----------------------------------------------
// Which keys a record is encrypted for comes from the server. So that a
// server cannot slip in a key of its own as an "api user", the owner pins
// each api user's KEK: an HMAC-SHA256 over the api user's id and public key,
// under a key derived from the owner's crypt key, which the server never has.
// The client encrypts only for api users whose pin it can verify.

const PIN_INFO = 'plandera:api-user-kek-pin:v1';

async function pinKey(cryptKey: CryptKey, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', cryptKey as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode(PIN_INFO) },
    material,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    [usage],
  );
}

function pinMessage(apiUserId: string, kekPublicKey: string): Uint8Array {
  return new TextEncoder().encode(`${apiUserId.trim().toLowerCase()}\n${kekPublicKey.trim().toLowerCase()}`);
}

export async function computeApiUserPin(cryptKey: CryptKey, apiUserId: string, kekPublicKey: string): Promise<string> {
  const tag = await crypto.subtle.sign('HMAC', await pinKey(cryptKey, 'sign'), pinMessage(apiUserId, kekPublicKey) as BufferSource);
  return Array.from(new Uint8Array(tag), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function verifyApiUserPin(
  cryptKey: CryptKey,
  apiUserId: string,
  kekPublicKey: string,
  pinHex: string | null | undefined,
): Promise<boolean> {
  if (!pinHex || !/^[0-9a-f]{64}$/i.test(pinHex)) {
    return false;
  }
  return crypto.subtle.verify(
    'HMAC',
    await pinKey(cryptKey, 'verify'),
    cryptKeyFromHex(pinHex.toLowerCase()) as BufferSource,
    pinMessage(apiUserId, kekPublicKey) as BufferSource,
  );
}

/** This crypt key's own KEK public key (lowercase hex). */
export async function ownKekPublicKey(cryptKey: CryptKey): Promise<string> {
  return (await deriveKekKeyPair(cryptKey)).kekPublicKey.trim().toLowerCase();
}

function toWrappedDekPayload(userId: string, wrapped: KekAsymmetricWrappedPayload): WrappedDekPayload {
  return {
    user_id: userId,
    kek_public_key: wrapped.kekPublicKey,
    algorithm: wrapped.algorithm,
    kem_ciphertext_hex: wrapped.kemCiphertextHex,
    wrapped_dek_hex: wrapped.wrappedDekHex,
    nonce_hex: wrapped.nonceHex,
    version: wrapped.version,
  };
}

// --- session persistence ----------------------------------------------------
// The crypt key lives in localStorage, never in a cookie: a cookie would be
// sent to the frontend server with every request, and no server may see it.
// It expires after 30 days, like the session it belongs to.

const CRYPT_KEY_STORAGE_KEY = 'plandera_crypt_key';
const CRYPT_KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LEGACY_CRYPT_KEY_COOKIE = /(?:^|;\s*)cryptKey=([^;]+)/;

interface StoredCryptKey {
  hex: string;
  expiresAt: number;
}

export const storeCryptKey = (cryptKey: CryptKey): void => {
  const stored: StoredCryptKey = {
    hex: cryptKeyToHex(cryptKey),
    expiresAt: Date.now() + CRYPT_KEY_TTL_MS,
  };
  localStorage.setItem(CRYPT_KEY_STORAGE_KEY, JSON.stringify(stored));
};

export const getStoredCryptKey = (): CryptKey | null => {
  migrateLegacyCryptKeyCookie();
  const raw = localStorage.getItem(CRYPT_KEY_STORAGE_KEY);
  if (!raw) {
    return null;
  }
  try {
    const stored = JSON.parse(raw) as StoredCryptKey;
    if (typeof stored.hex !== 'string' || !(stored.expiresAt > Date.now())) {
      localStorage.removeItem(CRYPT_KEY_STORAGE_KEY);
      return null;
    }
    return cryptKeyFromHex(stored.hex);
  } catch {
    localStorage.removeItem(CRYPT_KEY_STORAGE_KEY);
    return null;
  }
};

export const clearStoredCryptKey = (): void => {
  localStorage.removeItem(CRYPT_KEY_STORAGE_KEY);
  if (typeof document !== 'undefined') {
    document.cookie = 'cryptKey=;path=/;max-age=0';
  }
};

/** Earlier versions kept the key in a cookie; move it over once and delete the cookie. */
function migrateLegacyCryptKeyCookie(): void {
  if (typeof document === 'undefined') {
    return; // The phone app has no cookies
  }
  const match = LEGACY_CRYPT_KEY_COOKIE.exec(document.cookie);
  if (!match) {
    return;
  }
  document.cookie = 'cryptKey=;path=/;max-age=0';
  if (!localStorage.getItem(CRYPT_KEY_STORAGE_KEY)) {
    try {
      storeCryptKey(cryptKeyFromHex(match[1]));
    } catch {
      // A malformed legacy cookie is simply dropped.
    }
  }
}

// --- generic password-protected blob encryption, for the export/import
// "password protected" wrapper file. Unrelated to the account's own E2EE —
// just PBKDF2 + AES-GCM over the whole exported JSON via Web Crypto. -------

export type PasswordProtectedBlob = { ciphertext_hex: string; salt_hex: string; iv_hex: string };

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) out[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  return out;
}

async function derivePasswordAesKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 210_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptBlobWithPassword(data: unknown, password: string): Promise<PasswordProtectedBlob> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derivePasswordAesKey(password, salt);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data)));

  return { ciphertext_hex: bytesToHex(new Uint8Array(ciphertext)), salt_hex: bytesToHex(salt), iv_hex: bytesToHex(iv) };
}

export async function decryptBlobWithPassword<T>(blob: PasswordProtectedBlob, password: string): Promise<T> {
  const key = await derivePasswordAesKey(password, hexToBytes(blob.salt_hex));
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: hexToBytes(blob.iv_hex) },
    key,
    hexToBytes(blob.ciphertext_hex),
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as T;
};
