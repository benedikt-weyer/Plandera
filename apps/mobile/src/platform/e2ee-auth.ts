/**
 * Takes the place of `@e2ee-lib/e2ee-auth/web` in the app. The protocol is the
 * library's own core; only what it runs on differs: native libsodium, and
 * ML-KEM in JavaScript. That is slow without a JIT compiler, so the account's
 * key pair is derived once, and what was decrypted is kept (record-cache.ts).
 */
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { sha512 } from '@noble/hashes/sha2.js';
import {
  crypto_pwhash,
  crypto_pwhash_ALG_ARGON2ID13,
  crypto_pwhash_MEMLIMIT_INTERACTIVE,
  crypto_pwhash_OPSLIMIT_INTERACTIVE,
  crypto_pwhash_SALTBYTES,
  crypto_secretbox_easy,
  crypto_secretbox_KEYBYTES,
  crypto_secretbox_NONCEBYTES,
  crypto_secretbox_open_easy,
  randombytes_buf,
  ready,
} from 'react-native-libsodium';

import {
  createE2ee,
  type CryptKey,
  type KekAsymmetricDekEncryptedPayload,
  type KekKeyPairBytes,
} from '../../node_modules/@e2ee-lib/e2ee-auth/src/core';
import { recordCache } from './record-cache';

export type {
  CryptKey,
  DerivedApiTokenCredentials,
  DerivedCredentials,
  EncryptedPayload,
  KekAsymmetricDekEncryptedPayload,
  KekAsymmetricWrappedPayload,
  KekKeyPair,
} from '../../node_modules/@e2ee-lib/e2ee-auth/src/core';

let lastKeyPair: { seed: Uint8Array; keyPair: KekKeyPairBytes } | null = null;

function keyPairOf(seed: Uint8Array): KekKeyPairBytes {
  if (!lastKeyPair || !lastKeyPair.seed.every((byte, index) => byte === seed[index])) {
    const { publicKey, secretKey } = ml_kem768.keygen(seed);
    lastKeyPair = { seed: seed.slice(), keyPair: { publicKey, privateKey: secretKey } };
  }
  return lastKeyPair.keyPair;
}

const e2ee = createE2ee({
  ready,
  randomBytes: (size) => randombytes_buf(size),
  hash: (message) => sha512(message),
  hashBytes: 64,
  kekSeedBytes: 64,
  saltBytes: () => crypto_pwhash_SALTBYTES,
  secretboxKeyBytes: () => crypto_secretbox_KEYBYTES,
  secretboxNonceBytes: () => crypto_secretbox_NONCEBYTES,
  derivePasswordHash: (password, salt, keyLength) =>
    crypto_pwhash(
      keyLength,
      password,
      salt,
      crypto_pwhash_OPSLIMIT_INTERACTIVE,
      crypto_pwhash_MEMLIMIT_INTERACTIVE,
      crypto_pwhash_ALG_ARGON2ID13,
    ),
  encrypt: (message, nonce, key) => crypto_secretbox_easy(message, nonce, key),
  decrypt: (ciphertext, nonce, key) => crypto_secretbox_open_easy(ciphertext, nonce, key),
  deriveDeterministicKekKeyPair: async (seed) => keyPairOf(seed),
  encapsulateKek: async (publicKey) => ml_kem768.encapsulate(publicKey),
  decapsulateKek: async (cipherText, secretKey) => ml_kem768.decapsulate(cipherText, secretKey),
});

export const {
  createApiToken,
  createPasswordSalt,
  deriveApiTokenCredentials,
  deriveCredentials,
  deriveKekKeyPair,
  encryptStringWithAsymmetricKeks,
  normalizeEmail,
  rewrapAsymmetricEncryptedDek,
} = e2ee;

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

export async function decryptStringWithAsymmetricKek(
  payload: KekAsymmetricDekEncryptedPayload,
  cryptKey: CryptKey,
): Promise<string> {
  await ready;
  const known = recordCache.get(payload, cryptKey);
  if (known !== null) return known;
  // Lets the screen react in between when there is a lot to decrypt.
  await nextTask();
  const text = await e2ee.decryptStringWithAsymmetricKek(payload, cryptKey);
  recordCache.put(payload, cryptKey, text);
  return text;
}
