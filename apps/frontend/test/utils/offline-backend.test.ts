import { createMemoryOfflineRecordStore } from '@e2ee-lib/offline-provider/records';

import { ApiError } from '@/utils/api/api-error';
import type { BackendInterface } from '@/utils/api/backend-interface';
import { OfflineBackendImpl, isOfflineError } from '@/utils/api/offline-backend-impl';
import type { AuthSession, RealtimeMessage, RecoverAccountRequest, WrappedDekPayload } from '@/utils/api/types';

const OWNER = 'owner-1';
const PRINCIPAL = 'principal-1';

const session = {
  user: { id: OWNER, email: 'a@example.com', created_at: '' },
  access_token: 't',
  refresh_token: 'r',
  expires_at: 0,
  currentPrincipal: { id: PRINCIPAL, kind: 'user' },
  kekMetadatas: [],
  linkedPrincipals: [],
} as AuthSession;

function wrap(userId: string): WrappedDekPayload {
  return {
    user_id: userId,
    kek_public_key: `kek-${userId}`,
    algorithm: 'ml-kem-768',
    kem_ciphertext_hex: 'aa',
    wrapped_dek_hex: 'bb',
    nonce_hex: 'cc',
    version: 1,
  };
}

function payload(text: string) {
  return {
    algorithm: 'xsalsa20-poly1305',
    ciphertext_hex: text,
    nonce_hex: '00',
    version: 1,
    wrapped_deks: [wrap(PRINCIPAL), wrap('api-user-1')],
  };
}

type Row = Record<string, any> & { id: string };

/** An in-memory stand-in for the Rust backend that can be switched off like a dropped connection. */
class FakeRemote {
  online = true;
  /** Makes the next write fail as the server refusing it. */
  refuseNext: number | null = null;
  tables: Record<string, Map<string, Row>> = {
    can_do_list: new Map(),
    projects: new Map(),
    calendars: new Map(),
    calendar_events: new Map(),
    countdowns: new Map(),
  };
  settings: Row | null = null;
  calls: string[] = [];
  realtime = new Map<string, (payload: RealtimeMessage<any>) => void>();

  private check(call: string) {
    this.calls.push(call);
    if (!this.online) throw new ApiError("Can't reach the server.", null);
    if (this.refuseNext !== null) {
      const status = this.refuseNext;
      this.refuseNext = null;
      throw new ApiError('Refused.', status);
    }
  }

  private resource(table: string) {
    const rows = this.tables[table];
    const toResponse = (row: Row) => ({ ...row, wrapped_dek: row.wrapped_deks?.find((w: WrappedDekPayload) => w.user_id === PRINCIPAL) });
    return {
      getAll: async (options?: { all?: boolean }) => {
        this.check(`${table}.getAll`);
        let data = [...rows.values()];
        if (table === 'projects' && !options?.all) data = data.filter((row) => !row.parent_id);
        return { data: data.map(toResponse), error: null, count: data.length };
      },
      getById: async (id: string) => {
        this.check(`${table}.getById`);
        const row = rows.get(id);
        if (!row) throw new ApiError('Not found.', 404);
        return { data: toResponse(row), error: null, status: 200 };
      },
      create: async (request: Row) => {
        this.check(`${table}.create:${request.id}`);
        const existing = rows.get(request.id);
        if (existing) return { data: toResponse(existing), error: null, status: 200 };
        const now = new Date().toISOString();
        const row = { ...request, user_id: OWNER, created_at: now, updated_at: now, display_order: request.display_order ?? 0 };
        rows.set(row.id, row);
        return { data: toResponse(row), error: null, status: 200 };
      },
      update: async (request: Row) => {
        this.check(`${table}.update:${request.id}`);
        const row = rows.get(request.id);
        if (!row) throw new ApiError('Not found.', 404);
        const defined = Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined));
        const updated = { ...row, ...defined, updated_at: new Date().toISOString() };
        rows.set(row.id, updated);
        return { data: toResponse(updated), error: null, status: 200 };
      },
      delete: async (id: string) => {
        try {
          this.check(`${table}.delete:${id}`);
        } catch (error) {
          return { error: (error as Error).message, status: (error as ApiError).status };
        }
        if (!rows.delete(id)) return { error: 'Not found.', status: 404 };
        return { error: null };
      },
      subscribe: (callback: (payload: RealtimeMessage<any>) => void) => {
        this.realtime.set(table, callback);
        return { id: table, unsubscribe: () => this.realtime.delete(table) };
      },
    };
  }

  asBackend(): BackendInterface {
    return {
      auth: {
        signOut: async () => ({ error: null }),
        deleteAccount: async () => {
          this.calls.push('auth.deleteAccount');
          return { error: this.online ? null : "Can't reach the server." };
        },
      } as unknown as BackendInterface['auth'],
      canDoList: this.resource('can_do_list'),
      projects: this.resource('projects'),
      calendars: this.resource('calendars'),
      calendarEvents: { ...this.resource('calendar_events'), getByDateRange: async () => ({ data: [], error: null, count: 0 }) },
      countdowns: this.resource('countdowns'),
      userSettings: {
        get: async () => {
          this.check('userSettings.get');
          return { data: this.settings as any, error: null, status: 200 };
        },
        update: async (request: Row) => {
          this.check('userSettings.update');
          this.settings = { ...request };
          return { data: this.settings as any, error: null, status: 200 };
        },
      },
    } as unknown as BackendInterface;
  }
}

function setup() {
  const remote = new FakeRemote();
  const store = createMemoryOfflineRecordStore();
  const backend = new OfflineBackendImpl(remote.asBackend(), store, () => session);
  return { remote, store, backend };
}

describe('isOfflineError', () => {
  it('treats unreachable servers and gateway errors as offline, everything else as a refusal', () => {
    expect(isOfflineError(new ApiError('x', null))).toBe(true);
    expect(isOfflineError(new ApiError('x', 503))).toBe(true);
    expect(isOfflineError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isOfflineError(new ApiError('x', 400))).toBe(false);
    expect(isOfflineError(new ApiError('x', 500))).toBe(false);
  });
});

describe('OfflineBackendImpl', () => {
  it('sends creates straight to the server with a client-chosen id while online', async () => {
    const { remote, store, backend } = setup();

    const created = await backend.canDoList.create(payload('task'));

    expect(created.data?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(remote.tables.can_do_list.has(created.data!.id)).toBe(true);
    expect(await store.pendingOperations()).toHaveLength(0);
    expect((await store.get('can_do_list', created.data!.id))?.data).toMatchObject({ ciphertext_hex: 'task' });
  });

  it('serves reads from the local copy when the server is unreachable', async () => {
    const { remote, backend } = setup();
    await backend.canDoList.create(payload('task'));
    await backend.canDoList.getAll();

    remote.online = false;
    const offline = await backend.canDoList.getAll();

    expect(offline.data.map((task) => task.ciphertext_hex)).toEqual(['task']);
    expect(backend.getStatus().isOnline).toBe(false);
  });

  it('takes a to-do out of its project offline', async () => {
    const { remote, backend } = setup();
    remote.online = false;
    const project = await backend.projects.create({ ...payload('project'), display_order: 0 });
    const task = await backend.canDoList.create({ ...payload('task'), project_id: project.data!.id });

    await backend.canDoList.update({ id: task.data!.id, display_order: 1 });
    expect((await backend.canDoList.getAll()).data[0].project_id).toBe(project.data!.id);
    await backend.canDoList.update({ id: task.data!.id, project_id: null });
    expect((await backend.canDoList.getAll()).data[0].project_id).toBeUndefined();
  });

  it('queues offline writes, keeps them readable, and replays them in order once back online', async () => {
    const { remote, store, backend } = setup();
    remote.online = false;

    const project = await backend.projects.create({ ...payload('project'), display_order: 0 });
    const task = await backend.canDoList.create({ ...payload('task'), project_id: project.data!.id });
    await backend.canDoList.update({ id: task.data!.id, ...payload('task edited') });

    // Readable offline, decryptable with the current principal's own wrap.
    expect(task.data).toMatchObject({ project_id: project.data!.id, user_id: OWNER, wrapped_dek: wrap(PRINCIPAL) });
    const tasks = await backend.canDoList.getAll();
    expect(tasks.data.map((t) => t.ciphertext_hex)).toEqual(['task edited']);
    expect(backend.getStatus().pendingChanges).toBe(3);

    remote.online = true;
    remote.calls = [];
    await backend.sync();

    expect(remote.calls.filter((call) => !call.includes('getAll') && call !== 'userSettings.get')).toEqual([
      `projects.create:${project.data!.id}`,
      `can_do_list.create:${task.data!.id}`,
      `can_do_list.update:${task.data!.id}`,
    ]);
    expect(remote.tables.can_do_list.get(task.data!.id)).toMatchObject({ ciphertext_hex: 'task edited', project_id: project.data!.id });
    expect(await store.pendingOperations()).toHaveLength(0);
    expect(backend.getStatus()).toMatchObject({ isOnline: true, pendingChanges: 0, syncVersion: 1 });
  });

  it('forgets a task created and deleted offline instead of sending both', async () => {
    const { remote, store, backend } = setup();
    remote.online = false;

    const task = await backend.canDoList.create(payload('temp'));
    await backend.canDoList.delete(task.data!.id);

    expect(await store.pendingOperations()).toHaveLength(0);
    expect((await backend.canDoList.getAll()).data).toEqual([]);
  });

  it('drops a change the server refuses and reports it', async () => {
    const { remote, backend } = setup();
    remote.online = false;
    await backend.canDoList.create(payload('bad'));
    await backend.canDoList.create(payload('good'));

    remote.online = true;
    remote.refuseNext = 409;
    await backend.sync();

    expect([...remote.tables.can_do_list.values()].map((row) => row.ciphertext_hex)).toEqual(['good']);
    expect(backend.getStatus()).toMatchObject({ pendingChanges: 0, lastRejected: 1 });
  });

  it('mirrors the server cascade when a project is deleted offline', async () => {
    const { remote, backend } = setup();
    const parent = await backend.projects.create({ ...payload('parent'), display_order: 0 });
    const child = await backend.projects.create({ ...payload('child'), display_order: 0, parent_id: parent.data!.id });
    const inChild = await backend.canDoList.create({ ...payload('in child'), project_id: child.data!.id });
    const inbox = await backend.canDoList.create(payload('inbox'));
    await backend.projects.getAll({ all: true });
    await backend.canDoList.getAll();

    remote.online = false;
    await backend.projects.delete(parent.data!.id);

    expect((await backend.projects.getAll({ all: true })).data).toEqual([]);
    const tasks = (await backend.canDoList.getAll()).data;
    expect(tasks.map((t) => [t.id, t.project_id])).toEqual(
      expect.arrayContaining([
        [inChild.data!.id, undefined],
        [inbox.data!.id, undefined],
      ]),
    );

    remote.online = true;
    await backend.sync();
    expect(remote.calls).toContain(`projects.delete:${parent.data!.id}`);
  });

  it('keeps local changes when a pull returns the older server version', async () => {
    const { remote, store, backend } = setup();
    const task = await backend.canDoList.create(payload('v1'));
    remote.online = false;
    await backend.canDoList.update({ id: task.data!.id, ...payload('v2 offline') });

    await store.replaceCollection('can_do_list', [{ id: task.data!.id, data: { ...remote.tables.can_do_list.get(task.data!.id) } }]);

    expect((await store.get<{ ciphertext_hex: string }>('can_do_list', task.data!.id))?.data.ciphertext_hex).toBe('v2 offline');
  });

  it('hands the cached record on with a realtime delete, so it can be decrypted and removed', async () => {
    const { remote, backend } = setup();
    const task = await backend.canDoList.create(payload('task'));
    const received: RealtimeMessage<any>[] = [];
    backend.canDoList.subscribe((message) => received.push(message));

    remote.realtime.get('can_do_list')!({
      eventType: 'DELETE',
      schema: 'public',
      table: 'can_do_list',
      commit_timestamp: '',
      old: { id: task.data!.id },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(received).toHaveLength(1);
    expect(received[0].old).toMatchObject({ id: task.data!.id, ciphertext_hex: 'task' });
  });

  it('queues settings changes offline and serves them back', async () => {
    const { remote, backend } = setup();
    remote.online = false;

    const { wrapped_deks, ...ciphertext } = payload('settings');
    await backend.userSettings.update({ ...ciphertext, wrapped_deks });
    expect((await backend.userSettings.get()).data).toMatchObject({ ciphertext_hex: 'settings', wrapped_dek: wrap(PRINCIPAL) });

    remote.online = true;
    await backend.sync();
    expect(remote.settings).toMatchObject({ ciphertext_hex: 'settings' });
  });

  it('clears the local copy when the account is deleted, without syncing first', async () => {
    const { remote, backend } = setup();
    remote.online = false;
    await backend.canDoList.create(payload('queued') as any);
    remote.online = true;
    remote.calls = [];

    expect(await backend.auth.deleteAccount!()).toEqual({ error: null });
    expect(remote.calls).toEqual(['auth.deleteAccount']);
    remote.online = false;
    expect((await backend.canDoList.getAll()).data).toEqual([]);
  });

  it('keeps the local copy when deleting the account fails', async () => {
    const { remote, backend } = setup();
    remote.online = false;
    await backend.canDoList.create(payload('kept') as any);

    expect((await backend.auth.deleteAccount!()).error).toBeTruthy();
    expect((await backend.canDoList.getAll()).data).toHaveLength(1);
  });

  it('sends queued changes before a recovery changes the key, and stops if it cannot', async () => {
    const { remote, backend } = setup();
    const changed: string[] = [];
    const recoverRemotely = async (request: RecoverAccountRequest) => {
      try {
        await request.beforePasswordChange?.();
      } catch (error) {
        return { error: (error as Error).message };
      }
      changed.push(`password after ${remote.tables.can_do_list.size} saved`);
      return { error: null };
    };
    (backend as unknown as { remote: BackendInterface }).remote.auth.recoverAccount = recoverRemotely;
    const request = { email: 'a@example.com', recoveryKey: new Uint8Array(16), newPassword: 'new' };

    remote.online = false;
    await backend.canDoList.create(payload('queued') as never);
    expect((await backend.auth.recoverAccount!(request)).error).toMatch(/not saved/);
    expect(changed).toEqual([]);

    remote.online = true;
    expect(await backend.auth.recoverAccount!(request)).toEqual({ error: null });
    expect(changed).toEqual(['password after 1 saved']);
  });

  it('starts from an empty local copy when a different account signs in', async () => {
    const remote = new FakeRemote();
    const store = createMemoryOfflineRecordStore();
    await store.setMeta('owner', 'someone-else');
    await store.put('can_do_list', 'foreign', { id: 'foreign' });

    const backend = new OfflineBackendImpl(remote.asBackend(), store, () => session);
    remote.online = false;
    expect((await backend.canDoList.getAll()).data).toEqual([]);
  });
});
