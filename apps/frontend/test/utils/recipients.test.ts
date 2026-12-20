/**
 * @jest-environment node
 *
 * The client encrypts only for keys it can vouch for: its own (derived from
 * the crypt key) and api users the owner pinned. A server that presents any
 * other key must not get records encrypted for it.
 */
import {
  computeApiUserPin,
  createApiToken,
  createPasswordSalt,
  deriveApiTokenCredentials,
  deriveCredentials,
  deriveKekKeyPair,
  verifyApiUserPin,
} from '@/utils/cryptography/encryption';
import { resolveVerifiedRecipients, UntrustedKeyError, type RecipientPrincipal } from '@/utils/cryptography/recipients';

async function owner() {
  const credentials = await deriveCredentials('owner@example.com', 'owner password', await createPasswordSalt());
  return { ...credentials, kek: (await deriveKekKeyPair(credentials.cryptKey)).kekPublicKey };
}

async function apiUser() {
  const credentials = await deriveApiTokenCredentials(await createApiToken());
  return { id: crypto.randomUUID(), kek: credentials.kekKeyPair.kekPublicKey };
}

describe('api user pins', () => {
  it('verify only for the owner, api user id and key they were made for', async () => {
    const me = await owner();
    const other = await owner();
    const api = await apiUser();
    const forged = await apiUser();
    const pin = await computeApiUserPin(me.cryptKey, api.id, api.kek);

    expect(pin).toMatch(/^[0-9a-f]{64}$/);
    await expect(verifyApiUserPin(me.cryptKey, api.id, api.kek, pin)).resolves.toBe(true);
    await expect(verifyApiUserPin(me.cryptKey, api.id, api.kek.toUpperCase(), pin.toUpperCase())).resolves.toBe(true);
    await expect(verifyApiUserPin(me.cryptKey, api.id, forged.kek, pin)).resolves.toBe(false);
    await expect(verifyApiUserPin(me.cryptKey, forged.id, api.kek, pin)).resolves.toBe(false);
    await expect(verifyApiUserPin(other.cryptKey, api.id, api.kek, pin)).resolves.toBe(false);
    await expect(verifyApiUserPin(me.cryptKey, api.id, api.kek, null)).resolves.toBe(false);
    await expect(verifyApiUserPin(me.cryptKey, api.id, api.kek, 'zz')).resolves.toBe(false);
  });
});

describe('resolveVerifiedRecipients', () => {
  it('uses the derived own key and pinned api users', async () => {
    const me = await owner();
    const api = await apiUser();
    const linked: RecipientPrincipal[] = [
      { id: 'owner-id', kind: 'user', latestKekPublicKey: me.kek },
      { id: api.id, kind: 'api_user', latestKekPublicKey: api.kek, kekPinHex: await computeApiUserPin(me.cryptKey, api.id, api.kek) },
    ];

    await expect(resolveVerifiedRecipients(me.cryptKey, { id: 'owner-id', kind: 'user' }, linked)).resolves.toEqual({
      'owner-id': me.kek,
      [api.id]: api.kek,
    });
  });

  it('refuses to encrypt when the server presents another key as the owner\'s', async () => {
    const me = await owner();
    const attacker = await owner();

    await expect(
      resolveVerifiedRecipients(me.cryptKey, { id: 'owner-id', kind: 'user' }, [
        { id: 'owner-id', kind: 'user', latestKekPublicKey: attacker.kek },
      ]),
    ).rejects.toBeInstanceOf(UntrustedKeyError);
  });

  it('leaves out an api user the server added, or whose key it swapped', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const me = await owner();
    const api = await apiUser();
    const injected = await apiUser();
    const swapped = await apiUser();
    const recipients = await resolveVerifiedRecipients(me.cryptKey, { id: 'owner-id', kind: 'user' }, [
      { id: 'owner-id', kind: 'user', latestKekPublicKey: me.kek },
      // Added by the server, no pin.
      { id: injected.id, kind: 'api_user', latestKekPublicKey: injected.kek, kekPinHex: null },
      // A real api user's pin, but the server put its own key next to it.
      { id: api.id, kind: 'api_user', latestKekPublicKey: swapped.kek, kekPinHex: await computeApiUserPin(me.cryptKey, api.id, api.kek) },
      // A pin copied from another api user.
      {
        id: injected.id + '-copy',
        kind: 'api_user',
        latestKekPublicKey: api.kek,
        kekPinHex: await computeApiUserPin(me.cryptKey, api.id, api.kek),
      },
    ]);
    warn.mockRestore();

    expect(recipients).toEqual({ 'owner-id': me.kek });
  });

  it('encrypts for the derived own key even when the server reports none', async () => {
    const me = await owner();

    await expect(resolveVerifiedRecipients(me.cryptKey, { id: 'owner-id', kind: 'user' }, [])).resolves.toEqual({
      'owner-id': me.kek,
    });
  });
});
