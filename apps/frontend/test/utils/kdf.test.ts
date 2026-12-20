/**
 * @jest-environment node
 *
 * Versioned password hashing (utils/cryptography/kdf.ts): version 1 must stay
 * exactly what accounts made before versions existed use, and later versions
 * must feed the same key derivation with a stronger password hash.
 */
import { hkdfSync } from 'crypto';
import sodium from 'libsodium-wrappers-sumo';
import { createPasswordSalt, cryptKeyToHex, deriveCredentials } from '@/utils/cryptography/encryption';
import { deriveAccountCredentials, LATEST_KDF_VERSION } from '@/utils/cryptography/kdf';

const hkdfSha512 = (ikm: Uint8Array, info: string, length: number): string =>
  Buffer.from(hkdfSync('sha512', ikm, Buffer.alloc(64), Buffer.from(info, 'utf8'), length)).toString('hex');

describe('deriveAccountCredentials', () => {
  it('derives version 1 exactly like the library always did', async () => {
    const saltHex = await createPasswordSalt();
    const legacy = await deriveCredentials('User@Example.com', 'pass word', saltHex);
    const versioned = await deriveAccountCredentials('User@Example.com', 'pass word', saltHex, 1);

    expect(versioned).toEqual(legacy);
  });

  it('derives the latest version with Argon2id at 4 passes over 128 MiB', async () => {
    const saltHex = await createPasswordSalt();
    const credentials = await deriveAccountCredentials('user@example.com', 'pass word', saltHex, LATEST_KDF_VERSION);

    await sodium.ready;
    const expected = sodium.crypto_pwhash(
      64,
      'pass word',
      Buffer.from(saltHex, 'hex'),
      4,
      128 * 1024 * 1024,
      sodium.crypto_pwhash_ALG_ARGON2ID13,
    );
    expect(cryptKeyToHex(credentials.cryptKey)).toBe(Buffer.from(expected).toString('hex'));
    // The rest is the same derivation as version 1.
    expect(credentials.authKey).toBe(hkdfSha512(credentials.cryptKey, 'auth:', 64));
    expect(credentials.email).toBe('user@example.com');
  });

  it('gives the same password different keys under different versions', async () => {
    const saltHex = await createPasswordSalt();
    const v1 = await deriveAccountCredentials('user@example.com', 'pass word', saltHex, 1);
    const v2 = await deriveAccountCredentials('user@example.com', 'pass word', saltHex, 2);

    expect(cryptKeyToHex(v2.cryptKey)).not.toBe(cryptKeyToHex(v1.cryptKey));
    expect(v2.authKey).not.toBe(v1.authKey);
  });

  it('refuses unknown versions and bad input instead of guessing', async () => {
    const saltHex = await createPasswordSalt();
    await expect(deriveAccountCredentials('user@example.com', 'pw', saltHex, 99)).rejects.toThrow(/version 99/);
    await expect(deriveAccountCredentials('user@example.com', '   ', saltHex, 2)).rejects.toThrow();
    await expect(deriveAccountCredentials('no-at-sign', 'pw', saltHex, 2)).rejects.toThrow();
    await expect(deriveAccountCredentials('user@example.com', 'pw', 'abcd', 2)).rejects.toThrow();
  });
});
