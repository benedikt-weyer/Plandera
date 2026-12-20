/**
 * @jest-environment node
 *
 * End-to-end checks of auth and E2EE against a running backend:
 *
 *   PLANDERA_E2E_BACKEND_URL=http://127.0.0.1:3001 npx jest test/integration
 *
 * Use a throwaway database: the test registers accounts. Skipped without the
 * variable. It drives the real client (RustBackendImpl) for sign-up and the
 * password change, and plain HTTP for what an attacker would send.
 */
const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  },
  document: { cookie: '' },
});

import RustBackendImpl from '@/utils/api/rust-backend-impl';
import {
  computeApiUserPin,
  createApiToken,
  decryptJsonWithWrappedDek,
  decryptRecord,
  deriveApiTokenCredentials,
  deriveCredentials,
  encryptJsonForRecipient,
  encryptJsonForRecipients,
  encryptRecordForRecipients,
  getStoredCryptKey,
  RecordBindingError,
  ownKekPublicKey,
  rewrapWrappedDek,
  verifyApiUserPin,
  type CryptKey,
  type WrappedDekPayload,
} from '@/utils/cryptography/encryption';

const BASE = process.env.PLANDERA_E2E_BACKEND_URL ?? '';
const run = BASE ? describe : describe.skip;

type Json = any;

async function api(path: string, options: { token?: string; method?: string; body?: unknown } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let json: Json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: response.status, json };
}

/** Opens /ws, authenticates and collects every message until `close()`. */
async function openSocket(token: string) {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws`);
  const messages: Json[] = [];
  let closed = false;
  ws.onmessage = (event) => messages.push(JSON.parse(String(event.data)));
  ws.onclose = () => {
    closed = true;
  };
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => ws.send(JSON.stringify({ token }));
    const started = Date.now();
    const poll = setInterval(() => {
      if (messages.some((m) => m.type === 'auth_success')) {
        clearInterval(poll);
        resolve();
      } else if (messages.some((m) => m.type === 'auth_error') || Date.now() - started > 5000) {
        clearInterval(poll);
        reject(new Error('websocket auth failed'));
      }
    }, 20);
  });
  return { messages, isClosed: () => closed, close: () => ws.close() };
}

const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

run('auth and E2EE against a live backend', () => {
  const email = `e2e-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  const password = 'first password, long enough';
  const newPassword = 'second password, also long enough';

  const client = new RustBackendImpl(BASE, BASE.replace(/^http/, 'ws') + '/ws');
  let ownerId = '';
  let ownerToken = '';
  let cryptKey: CryptKey;
  let ownerKek = '';
  const events: Record<'a' | 'b' | 'c', string> = { a: '', b: '', c: '' };

  let apiUserId = '';
  let apiUsername = '';
  let apiUserKek = '';
  let apiUserToken = '';
  let apiUserCryptKey: CryptKey;

  async function createEvent(token: string, title: string, recipients: Record<string, string>) {
    const encrypted = await encryptJsonForRecipients({ title }, recipients);
    const { status, json } = await api('/api/calendar-events', { token, body: encrypted });
    expect(status).toBe(200);
    return json.data;
  }

  async function getEvent(token: string, id: string) {
    return api(`/api/calendar-events/${id}`, { token });
  }

  beforeAll(async () => {
    const { error } = await client.auth.signUp({ email, password } as never);
    expect(error).toBeNull();
    ownerToken = store.get('auth_token')!;
    ownerId = JSON.parse(store.get('auth_session')!).currentPrincipal.id;
    cryptKey = getStoredCryptKey()!;
    ownerKek = await ownKekPublicKey(cryptKey);

    for (const key of ['a', 'b', 'c'] as const) {
      events[key] = (await createEvent(ownerToken, `event ${key}`, { [ownerId]: ownerKek })).id;
    }
    const settings = await encryptJsonForRecipient({ theme: 'dark' }, ownerId, ownerKek);
    expect((await api('/api/user-settings', { token: ownerToken, method: 'PUT', body: settings })).status).toBe(200);

    // An api user, made like the settings page does it, granted event b only.
    const tokenHex = await createApiToken();
    const apiCredentials = await deriveApiTokenCredentials(tokenHex);
    apiUserId = crypto.randomUUID();
    apiUserKek = apiCredentials.kekKeyPair.kekPublicKey;
    apiUserCryptKey = apiCredentials.cryptKey;
    const label = await encryptJsonForRecipients('e2e api user', { [ownerId]: ownerKek, [apiUserId]: apiUserKek });
    const created = await api('/api/auth/api-users', {
      token: ownerToken,
      body: {
        apiUserId,
        authKey: apiCredentials.authKey,
        kekPublicKey: apiUserKek,
        encryptedLabel: {
          algorithm: label.algorithm,
          ciphertext_hex: label.ciphertext_hex,
          nonce_hex: label.nonce_hex,
          version: label.version,
        },
        encryptedLabelDeks: label.wrapped_deks,
        kekPinHex: await computeApiUserPin(cryptKey, apiUserId, apiUserKek),
      },
    });
    expect(created.status).toBe(200);
    apiUsername = created.json.data.username;

    const eventB = (await getEvent(ownerToken, events.b)).json.data;
    // Through the real client, as the settings page's "Grant access" does.
    const grant = await client.apiUsers.provisionDeks(apiUserId, [
      { resource_id: events.b, wrapped_dek: await rewrapWrappedDek(eventB.wrapped_dek, cryptKey, apiUserId, apiUserKek) },
    ]);
    expect(grant.data?.id).toBe(apiUserId);

    const login = await api('/api/auth/login-api-user', { body: { username: apiUsername, authKey: apiCredentials.authKey } });
    expect(login.status).toBe(200);
    apiUserToken = login.json.data.token;
  }, 60_000);

  describe('api users only reach what was shared with them', () => {
    it('lists and reads only the shared record', async () => {
      const list = await api('/api/calendar-events', { token: apiUserToken });
      expect(list.json.data.map((event: Json) => event.id)).toEqual([events.b]);
      expect((await getEvent(apiUserToken, events.a)).status).toBe(404);

      const b = (await getEvent(apiUserToken, events.b)).json.data;
      await expect(decryptJsonWithWrappedDek(b, b.wrapped_dek, apiUserCryptKey)).resolves.toEqual({ title: 'event b' });
    });

    it('cannot change or delete a record that was not shared', async () => {
      const content = await encryptJsonForRecipients({ title: 'overwritten' }, { [ownerId]: ownerKek, [apiUserId]: apiUserKek });
      expect((await api(`/api/calendar-events/${events.a}`, { token: apiUserToken, method: 'PUT', body: content })).status).toBe(404);
      expect((await api(`/api/calendar-events/${events.a}`, { token: apiUserToken, method: 'DELETE' })).status).toBe(404);

      const a = (await getEvent(ownerToken, events.a)).json.data;
      await expect(decryptJsonWithWrappedDek(a, a.wrapped_dek, cryptKey)).resolves.toEqual({ title: 'event a' });
    });

    it('cannot overwrite the owner\'s settings', async () => {
      const settings = await encryptJsonForRecipients({ theme: 'evil' }, { [ownerId]: ownerKek, [apiUserId]: apiUserKek });
      expect((await api('/api/user-settings', { token: apiUserToken, method: 'PUT', body: settings })).status).toBe(404);
    });

    it('can edit a shared record, but must keep the owner able to read it', async () => {
      const withoutOwner = await encryptJsonForRecipient({ title: 'b, hidden from owner' }, apiUserId, apiUserKek);
      expect((await api(`/api/calendar-events/${events.b}`, { token: apiUserToken, method: 'PUT', body: withoutOwner })).status).toBe(400);

      const both = await encryptJsonForRecipients({ title: 'b, edited by api user' }, { [ownerId]: ownerKek, [apiUserId]: apiUserKek });
      expect((await api(`/api/calendar-events/${events.b}`, { token: apiUserToken, method: 'PUT', body: both })).status).toBe(200);
      const b = (await getEvent(ownerToken, events.b)).json.data;
      await expect(decryptJsonWithWrappedDek(b, b.wrapped_dek, cryptKey)).resolves.toEqual({ title: 'b, edited by api user' });
    });

    it('creates records only together with the owner\'s wrap', async () => {
      const withoutOwner = await encryptJsonForRecipient({ title: 'private' }, apiUserId, apiUserKek);
      expect((await api('/api/calendar-events', { token: apiUserToken, body: withoutOwner })).status).toBe(400);
      const created = await createEvent(apiUserToken, 'from api user', { [ownerId]: ownerKek, [apiUserId]: apiUserKek });
      expect((await getEvent(ownerToken, created.id)).status).toBe(200);
    });

    it('hears over the websocket only about shared records, with its own wrap', async () => {
      const socket = await openSocket(apiUserToken);
      for (const key of ['a', 'b'] as const) {
        const content = await encryptJsonForRecipients(
          { title: `${key} pushed` },
          key === 'b' ? { [ownerId]: ownerKek, [apiUserId]: apiUserKek } : { [ownerId]: ownerKek },
        );
        expect((await api(`/api/calendar-events/${events[key]}`, { token: ownerToken, method: 'PUT', body: content })).status).toBe(200);
      }
      await settle();
      socket.close();

      const changes = socket.messages.filter((m) => m.event_type);
      expect(changes.map((m) => m.record_id)).toEqual([events.b]);
      expect(changes[0].data.wrapped_dek.user_id).toBe(apiUserId);
      await expect(decryptJsonWithWrappedDek(changes[0].data, changes[0].data.wrapped_dek, apiUserCryptKey)).resolves.toEqual({
        title: 'b pushed',
      });
    });
  });

  it('detects a record whose ciphertext the server moved to another record', async () => {
    const binding = (id: string) => ({ table: 'calendar_events', id });
    const first = await api('/api/calendar-events', {
      token: ownerToken,
      body: { id: crypto.randomUUID(), ...(await encryptRecordForRecipients({ title: 'first' }, { [ownerId]: ownerKek }, binding('placeholder'))) },
    });
    // Written for its own id, as the client does; then served under another one.
    const id = crypto.randomUUID();
    const bound = await encryptRecordForRecipients({ title: 'bound' }, { [ownerId]: ownerKek }, binding(id));
    expect((await api('/api/calendar-events', { token: ownerToken, body: { id, ...bound } })).status).toBe(200);
    const served = (await getEvent(ownerToken, id)).json.data;

    await expect(decryptRecord(served, served.wrapped_dek, cryptKey, binding(id))).resolves.toEqual({ title: 'bound' });
    await expect(decryptRecord(served, served.wrapped_dek, cryptKey, binding(first.json.data.id))).rejects.toBeInstanceOf(
      RecordBindingError,
    );
  });

  describe('wraps the server accepts', () => {
    it('drops a wrap for a principal outside the account', async () => {
      const stranger = crypto.randomUUID();
      const content = await encryptJsonForRecipients({ title: 'c again' }, { [ownerId]: ownerKek, [stranger]: apiUserKek });
      expect((await api(`/api/calendar-events/${events.c}`, { token: ownerToken, method: 'PUT', body: content })).status).toBe(200);
      const deks = (await api('/api/auth/owner-deks', { token: ownerToken })).json.data;
      expect(deks.some((entry: Json) => entry.wrappedDek.user_id === stranger)).toBe(false);
    });

    it('refuses a wrap for a key that is not the recipient\'s', async () => {
      const content = await encryptJsonForRecipients({ title: 'c' }, { [ownerId]: ownerKek });
      content.wrapped_deks.push({ ...(content.wrapped_deks[0] as WrappedDekPayload), user_id: apiUserId });
      expect((await api(`/api/calendar-events/${events.c}`, { token: ownerToken, method: 'PUT', body: content })).status).toBe(400);
    });
  });

  describe('password change', () => {
    it('needs the current password', async () => {
      const wrong = await deriveCredentials(email, 'not my password', (await api('/api/auth/salt', { body: { email } })).json.data.saltHex);
      const next = await deriveCredentials(email, newPassword, (await api('/api/auth/salt', { body: { email } })).json.data.saltHex);
      const rotate = await api('/api/auth/rotate-password', {
        token: ownerToken,
        body: { currentAuthKey: wrong.authKey, newAuthKey: next.authKey, kekPublicKey: await ownKekPublicKey(next.cryptKey), rewrappedDeks: [] },
      });
      expect(rotate.status).toBe(401);

      const { error } = await client.auth.updatePassword({ currentPassword: 'not my password', password: newPassword });
      expect(error).toMatch(/current password/i);
    });

    it('changes nothing unless every key is rewrapped', async () => {
      const saltHex = (await api('/api/auth/salt', { body: { email } })).json.data.saltHex;
      const current = await deriveCredentials(email, password, saltHex);
      const next = await deriveCredentials(email, newPassword, saltHex);
      const nextKek = await ownKekPublicKey(next.cryptKey);
      const deks = (await api('/api/auth/owner-deks', { token: ownerToken })).json.data as Json[];
      const rewrapped = await Promise.all(
        deks.slice(1).map(async (entry) => ({
          resourceId: entry.resourceId,
          wrappedDek: await rewrapWrappedDek(entry.wrappedDek, cryptKey, ownerId, nextKek),
        })),
      );
      const rotate = await api('/api/auth/rotate-password', {
        token: ownerToken,
        body: { currentAuthKey: current.authKey, newAuthKey: next.authKey, kekPublicKey: nextKek, rewrappedDeks: rewrapped },
      });
      expect(rotate.status).toBe(409);
      expect((await api('/api/auth/login', { body: { email, authKey: current.authKey } })).status).toBe(200);
      expect((await api('/api/auth/me', { token: ownerToken })).status).toBe(200);
    });

    it('rewraps everything at once, revokes old sessions and keeps all data readable', async () => {
      const oldAccessToken = store.get('auth_token')!;
      const oldRefreshToken = store.get('refresh_token')!;
      const otherDevice = await openSocket(oldAccessToken);

      const { error } = await client.auth.updatePassword({ currentPassword: password, password: newPassword });
      expect(error).toBeNull();
      await settle();

      // Old sessions are over, on HTTP and on the websocket.
      expect((await api('/api/auth/me', { token: oldAccessToken })).status).toBe(401);
      expect((await api('/api/auth/refresh', { body: { refreshToken: oldRefreshToken } })).status).toBe(401);
      expect(otherDevice.messages.some((m) => m.event_type === 'SESSION_REVOKED')).toBe(true);
      expect(otherDevice.isClosed()).toBe(true);
      // An api user's own session is not tied to the owner's password.
      expect((await api('/api/calendar-events', { token: apiUserToken })).status).toBe(200);

      // The new password signs in; the old one does not.
      const saltHex = (await api('/api/auth/salt', { body: { email } })).json.data.saltHex;
      const oldCredentials = await deriveCredentials(email, password, saltHex);
      const next = await deriveCredentials(email, newPassword, saltHex);
      expect((await api('/api/auth/login', { body: { email, authKey: oldCredentials.authKey } })).status).toBe(401);
      const login = await api('/api/auth/login', { body: { email, authKey: next.authKey } });
      expect(login.status).toBe(200);
      const newToken = login.json.data.token;
      const newKek = await ownKekPublicKey(next.cryptKey);

      // Every key of the owner is on the new KEK, and opens with the new password.
      const deks = (await api('/api/auth/owner-deks', { token: newToken })).json.data as Json[];
      expect(deks.length).toBeGreaterThanOrEqual(6);
      expect(deks.every((entry) => entry.wrappedDek.kek_public_key === newKek)).toBe(true);
      const a = (await getEvent(newToken, events.a)).json.data;
      await expect(decryptJsonWithWrappedDek(a, a.wrapped_dek, next.cryptKey)).resolves.toEqual({ title: 'a pushed' });
      const settings = (await api('/api/user-settings', { token: newToken })).json.data;
      await expect(decryptJsonWithWrappedDek(settings, settings.wrapped_dek, next.cryptKey)).resolves.toEqual({ theme: 'dark' });

      // The api user keeps its label readable and stays pinned under the new key.
      const apiUser = (await api(`/api/auth/api-users/${apiUserId}`, { token: newToken })).json.data;
      await expect(decryptJsonWithWrappedDek(apiUser.encryptedLabel, apiUser.encryptedLabelDek, next.cryptKey)).resolves.toBe(
        'e2e api user',
      );
      await expect(verifyApiUserPin(next.cryptKey, apiUserId, apiUser.latestKekPublicKey, apiUser.kekPinHex)).resolves.toBe(true);

      // A device that missed the change cannot write records for the old key.
      const stale = await encryptJsonForRecipient({ title: 'stale' }, ownerId, ownerKek);
      expect((await api('/api/calendar-events', { token: newToken, body: stale })).status).toBe(400);
      ownerToken = newToken;
    }, 60_000);

    it('refuses to reuse an earlier password', async () => {
      const saltHex = (await api('/api/auth/salt', { body: { email } })).json.data.saltHex;
      const current = await deriveCredentials(email, newPassword, saltHex);
      const old = await deriveCredentials(email, password, saltHex);
      const rotate = await api('/api/auth/rotate-password', {
        token: ownerToken,
        body: { currentAuthKey: current.authKey, newAuthKey: old.authKey, kekPublicKey: await ownKekPublicKey(old.cryptKey), rewrappedDeks: [] },
      });
      expect(rotate.status).toBe(400);
    });
  });

  it('slows down password guessing', async () => {
    const target = `e2e-guess-${Date.now()}@example.com`;
    const other = new RustBackendImpl(BASE, BASE.replace(/^http/, 'ws') + '/ws');
    const saved = new Map(store);
    expect((await other.auth.signUp({ email: target, password: 'the real one' } as never)).error).toBeNull();
    store.clear();
    saved.forEach((value, key) => store.set(key, value));

    const { saltHex } = (await api('/api/auth/salt', { body: { email: target } })).json.data;
    const wrong = await deriveCredentials(target, 'a guess', saltHex);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      statuses.push((await api('/api/auth/login', { body: { email: target, authKey: wrong.authKey } })).status);
    }
    expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    // Even the right password waits until the window has passed.
    const right = await deriveCredentials(target, 'the real one', saltHex);
    const blocked = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: target, authKey: right.authKey }),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
  }, 60_000);

  it('ends an api user\'s session as soon as it is deleted', async () => {
    const socket = await openSocket(apiUserToken);
    expect((await api(`/api/auth/api-users/${apiUserId}`, { token: ownerToken, method: 'DELETE' })).status).toBe(200);
    await settle();
    expect((await api('/api/calendar-events', { token: apiUserToken })).status).toBe(401);
    expect(socket.isClosed()).toBe(true);
  });
});
