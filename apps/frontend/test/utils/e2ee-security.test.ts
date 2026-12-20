/**
 * @jest-environment node
 *
 * Security properties of the E2EE stack (see encryption.test.ts for why this
 * runs in the node environment): key separation, that the hand-rolled HKDF in
 * @e2ee-lib/e2ee-auth matches the standard, and that every ciphertext layer
 * is authenticated, so a wrong key or a tampered field fails instead of
 * decrypting to garbage.
 */
import { hkdfSync } from 'crypto';
import { createWebOqsKekAdapter } from '@e2ee-lib/oqs-kek/web';
import {
  cryptKeyToHex,
  decryptJsonWithWrappedDek,
  deriveApiTokenCredentials,
  deriveCredentials,
  deriveKekKeyPair,
  encryptJsonForRecipient,
  encryptJsonForRecipients,
  rewrapDekForRecipient,
  createApiToken,
  createPasswordSalt,
  decryptRecord,
  encryptRecordForRecipients,
  RecordBindingError,
  type CryptKey,
  type EncryptedRecordPayload,
  type WrappedDekPayload,
} from '@/utils/cryptography/encryption';

const hkdfSha512 = (ikm: Uint8Array, info: string, length: number): string =>
  Buffer.from(hkdfSync('sha512', ikm, Buffer.alloc(64), Buffer.from(info, 'utf8'), length)).toString('hex');

/** Flips the lowest bit of the byte at `index` of a hex string. */
const flipHexByte = (hex: string, index = 0): string => {
  const byte = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16) ^ 0x01;
  return hex.slice(0, index * 2) + byte.toString(16).padStart(2, '0') + hex.slice(index * 2 + 2);
};

async function account(email: string, password: string) {
  const saltHex = await createPasswordSalt();
  const credentials = await deriveCredentials(email, password, saltHex);
  const kek = await deriveKekKeyPair(credentials.cryptKey);
  return { ...credentials, saltHex, kek };
}

describe('E2EE security properties', () => {
  describe('key derivation', () => {
    it('derives the auth key with standard HKDF-SHA512 (info "auth:") from the crypt key', async () => {
      const { authKey, cryptKey } = await account('user@example.com', 'a password');

      expect(cryptKey).toHaveLength(64);
      expect(authKey).toBe(hkdfSha512(cryptKey, 'auth:', 64));
    });

    it('derives the ML-KEM-768 key pair from the "kek-seed:" subkey of the crypt key', async () => {
      const { cryptKey, kek } = await account('user@example.com', 'a password');
      const seed = Buffer.from(hkdfSha512(cryptKey, 'kek-seed:', 64), 'hex');
      const expected = await createWebOqsKekAdapter().deriveDeterministicKeyPair(new Uint8Array(seed));

      expect(kek.publicKeyHex).toBe(Buffer.from(expected.publicKey).toString('hex'));
      expect(kek.publicKeyHex).toHaveLength(1184 * 2);
    });

    it('never sends anything to the server that equals or contains the crypt key', async () => {
      const { authKey, cryptKey, kek } = await account('user@example.com', 'a password');
      const cryptKeyHex = cryptKeyToHex(cryptKey);

      expect(authKey).not.toBe(cryptKeyHex);
      expect(authKey).not.toContain(cryptKeyHex.slice(0, 32));
      expect(kek.publicKeyHex).not.toContain(cryptKeyHex.slice(0, 32));
    });

    it('gives the same password different keys under different salts', async () => {
      const a = await account('user@example.com', 'same password');
      const b = await account('user@example.com', 'same password');

      expect(a.saltHex).not.toBe(b.saltHex);
      expect(cryptKeyToHex(a.cryptKey)).not.toBe(cryptKeyToHex(b.cryptKey));
      expect(a.authKey).not.toBe(b.authKey);
      expect(a.kek.publicKeyHex).not.toBe(b.kek.publicKeyHex);
    });

    it('refuses a salt of the wrong length instead of deriving a weaker key', async () => {
      await expect(deriveCredentials('user@example.com', 'pw', 'aabb')).rejects.toThrow();
      await expect(deriveCredentials('user@example.com', 'pw', 'zz'.repeat(16))).rejects.toThrow();
    });

    it('gives an api token its own, independent keys', async () => {
      const token = await createApiToken();
      const credentials = await deriveApiTokenCredentials(token);

      expect(token).toHaveLength(128);
      expect(credentials.authKey).toBe(hkdfSha512(credentials.cryptKey, 'auth:', 64));
      expect(credentials.kekKeyPair.publicKeyHex).toBe(
        (await deriveKekKeyPair(credentials.cryptKey)).publicKeyHex,
      );
    });
  });

  describe('record encryption', () => {
    let owner: Awaited<ReturnType<typeof account>>;
    let stranger: Awaited<ReturnType<typeof account>>;
    let record: EncryptedRecordPayload;
    let wrap: WrappedDekPayload;

    beforeAll(async () => {
      owner = await account('owner@example.com', 'owner password');
      stranger = await account('stranger@example.com', 'stranger password');
      record = await encryptJsonForRecipient({ title: 'secret' }, 'owner-id', owner.kek.kekPublicKey);
      wrap = record.wrapped_deks[0];
    });

    const decrypt = (r: EncryptedRecordPayload, w: WrappedDekPayload, key: CryptKey) =>
      decryptJsonWithWrappedDek<{ title: string }>(r, w, key);

    it('decrypts with the right crypt key', async () => {
      await expect(decrypt(record, wrap, owner.cryptKey)).resolves.toEqual({ title: 'secret' });
    });

    it('uses a fresh DEK and nonce for every encryption of the same data', async () => {
      const again = await encryptJsonForRecipient({ title: 'secret' }, 'owner-id', owner.kek.kekPublicKey);

      expect(again.ciphertext_hex).not.toBe(record.ciphertext_hex);
      expect(again.nonce_hex).not.toBe(record.nonce_hex);
      expect(again.wrapped_deks[0].kem_ciphertext_hex).not.toBe(wrap.kem_ciphertext_hex);
    });

    it('does not decrypt with another account\'s crypt key', async () => {
      await expect(decrypt(record, wrap, stranger.cryptKey)).rejects.toThrow();
    });

    it('does not decrypt when the wrap claims another account\'s KEK', async () => {
      await expect(
        decrypt(record, { ...wrap, kek_public_key: stranger.kek.kekPublicKey }, stranger.cryptKey),
      ).rejects.toThrow();
    });

    it.each([
      ['ciphertext_hex', 'record'],
      ['nonce_hex', 'record'],
      ['wrapped_dek_hex', 'wrap'],
      ['nonce_hex', 'wrap'],
      ['kem_ciphertext_hex', 'wrap'],
    ] as const)('rejects a tampered %s of the %s', async (field, target) => {
      const tamperedRecord = target === 'record' ? { ...record, [field]: flipHexByte(record[field], 3) } : record;
      const tamperedWrap = target === 'wrap' ? { ...wrap, [field]: flipHexByte(wrap[field], 3) } : wrap;

      await expect(decrypt(tamperedRecord, tamperedWrap, owner.cryptKey)).rejects.toThrow();
    });

    it('rejects a truncated ciphertext', async () => {
      await expect(
        decrypt({ ...record, ciphertext_hex: record.ciphertext_hex.slice(0, -2) }, wrap, owner.cryptKey),
      ).rejects.toThrow();
    });

    it('lets each recipient open only its own wrap', async () => {
      const shared = await encryptJsonForRecipients(
        { title: 'shared' },
        { 'owner-id': owner.kek.kekPublicKey, 'stranger-id': stranger.kek.kekPublicKey },
      );
      const ownerWrap = shared.wrapped_deks.find((w) => w.user_id === 'owner-id')!;
      const strangerWrap = shared.wrapped_deks.find((w) => w.user_id === 'stranger-id')!;

      await expect(decrypt(shared, ownerWrap, owner.cryptKey)).resolves.toEqual({ title: 'shared' });
      await expect(decrypt(shared, strangerWrap, stranger.cryptKey)).resolves.toEqual({ title: 'shared' });
      await expect(decrypt(shared, strangerWrap, owner.cryptKey)).rejects.toThrow();
      await expect(decrypt(shared, ownerWrap, stranger.cryptKey)).rejects.toThrow();
    });

    it('rewraps only with the current owner\'s crypt key', async () => {
      const rewrapped = await rewrapDekForRecipient(
        record,
        wrap,
        owner.cryptKey,
        'stranger-id',
        stranger.kek.kekPublicKey,
      );

      await expect(decrypt(record, rewrapped, stranger.cryptKey)).resolves.toEqual({ title: 'secret' });
      await expect(
        rewrapDekForRecipient(record, wrap, stranger.cryptKey, 'stranger-id', stranger.kek.kekPublicKey),
      ).rejects.toThrow();
    });

    it('refuses to encrypt for a public key that is not ML-KEM-768 sized', async () => {
      await expect(encryptJsonForRecipient({ a: 1 }, 'x', 'aa'.repeat(32))).rejects.toThrow();
    });
  });
});

describe('records bound to their table and id', () => {
  let me: Awaited<ReturnType<typeof account>>;

  beforeAll(async () => {
    me = await account('binding@example.com', 'binding password');
  });

  const recipients = () => ({ 'owner-id': me.kek.kekPublicKey });

  it('round-trips the data for the record it was written for', async () => {
    const record = await encryptRecordForRecipients({ title: 'mine' }, recipients(), { table: 'calendar_events', id: 'AAA-1' });

    await expect(
      decryptRecord(record, record.wrapped_deks[0], me.cryptKey, { table: 'calendar_events', id: 'aaa-1' }),
    ).resolves.toEqual({ title: 'mine' });
  });

  it('refuses a record served under another id or table', async () => {
    const record = await encryptRecordForRecipients({ title: 'moved' }, recipients(), { table: 'calendar_events', id: 'a' });

    await expect(
      decryptRecord(record, record.wrapped_deks[0], me.cryptKey, { table: 'calendar_events', id: 'b' }),
    ).rejects.toBeInstanceOf(RecordBindingError);
    await expect(
      decryptRecord(record, record.wrapped_deks[0], me.cryptKey, { table: 'can_do_list', id: 'a' }),
    ).rejects.toBeInstanceOf(RecordBindingError);
  });

  it('still reads records written before the binding existed', async () => {
    const legacy = await encryptJsonForRecipient({ title: 'old' }, 'owner-id', me.kek.kekPublicKey);

    await expect(
      decryptRecord(legacy, legacy.wrapped_deks[0], me.cryptKey, { table: 'calendar_events', id: 'x' }),
    ).resolves.toEqual({ title: 'old' });
  });
});
