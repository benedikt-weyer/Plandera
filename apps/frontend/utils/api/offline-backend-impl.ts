/**
 * Offline layer: implements BackendInterface on top of another
 * BackendInterface (the Rust backend) and keeps working when the server
 * cannot be reached.
 *
 * - Reads go to the server when it answers and are copied into a local
 *   store; without a connection they are answered from that copy.
 * - Writes go straight to the server when it answers and nothing is queued.
 *   Otherwise they are applied to the local copy and queued, then replayed
 *   in order once the server answers again.
 *
 * Everything stored locally is the same ciphertext the server stores (this
 * sits below DecryptedBackendImpl), so nothing readable lands on disk.
 * Records get their final id on the client, so a record created offline can
 * be referred to by others before it reaches the server.
 */

import type { OfflineOperation, OfflineRecordStore } from '@e2ee-lib/offline-provider/records';

import { BackendInterface } from './backend-interface';
import { UNSAVED_CHANGES } from '../auth/password';
import { ApiError } from './api-error';
import {
  ApiResponse,
  AuthSession,
  CalendarEncrypted,
  CalendarEventEncrypted,
  CanDoItemEncrypted,
  CountdownEncrypted,
  CreateCalendarEventRequest,
  CreateCalendarRequest,
  CreateCanDoItemRequest,
  CreateCountdownRequest,
  CreateProjectRequest,
  PaginatedResponse,
  ProjectEncrypted,
  QueryOptions,
  RealtimeMessage,
  RealtimeSubscription,
  UpdateCalendarEventRequest,
  UpdateCalendarRequest,
  UpdateCanDoItemRequest,
  UpdateCountdownRequest,
  UpdateProjectRequest,
  UpdateUserSettingsRequest,
  UserSettingsEncrypted,
  WrappedDekPayload,
} from './types';

export type OfflineCollection =
  | 'can_do_list'
  | 'projects'
  | 'calendars'
  | 'calendar_events'
  | 'countdowns'
  | 'user_settings';

const USER_SETTINGS_ID = 'current';
const OWNER_META_KEY = 'owner';
/** How often to retry while writes are waiting and the server does not answer. */
const RETRY_INTERVAL_MS = 30_000;
const RECOVERY_UNSUPPORTED = 'Recovery phrases are not supported by this backend';

export type OfflineSyncStatus = {
  /** False after a request found the server unreachable, until one succeeds again. */
  isOnline: boolean;
  isSyncing: boolean;
  /** Writes made offline that the server has not seen yet. */
  pendingChanges: number;
  /** Raised after each sync that pulled the server's data, so views can reload. */
  syncVersion: number;
  /** Offline writes the server refused during the last sync (dropped). */
  lastRejected: number;
  /** When the local copy last matched the server (ISO time), or null if not yet in this session. */
  lastSyncAt: string | null;
};

/** What the offline layer needs from the transport beyond BackendInterface. */
export interface OfflineCapableRemote extends BackendInterface {
  /** Reconnects realtime updates, e.g. once the network is back. */
  reconnectRealtime?(): void;
}

type DeleteResult = { error: string | null; status?: number | null };

type EncryptedRecord = { id: string; updated_at?: string };

/** Network failures (and a proxy saying the backend is down) mean "try again later"; anything else is a refusal. */
export function isOfflineError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === null || error.status === 502 || error.status === 503 || error.status === 504;
  }
  return error instanceof TypeError;
}

export function generateRecordId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // crypto.randomUUID only exists in secure contexts (https, localhost); a
  // self-hosted instance on plain http still has getRandomValues.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class OfflineBackendImpl implements BackendInterface {
  private status: OfflineSyncStatus = {
    isOnline: true,
    isSyncing: false,
    pendingChanges: 0,
    syncVersion: 0,
    lastRejected: 0,
    lastSyncAt: null,
  };

  private listeners = new Set<() => void>();

  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  private syncPromise: Promise<void> | null = null;

  private ownerChecked: Promise<void> | null = null;

  constructor(
    private readonly remote: OfflineCapableRemote,
    private readonly store: OfflineRecordStore,
    private readonly readSession: () => AuthSession | null = readStoredSession,
  ) {
    this.store.subscribe(() => {
      this.setStatus({ pendingChanges: this.store.getSnapshot().pendingOperationCount });
    });

    // The phone app has a `window` without these events and calls sync() itself.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', () => {
        this.remote.reconnectRealtime?.();
        void this.sync();
      });
      window.addEventListener('offline', () => this.setStatus({ isOnline: false }));
      if (navigator.onLine === false) {
        this.status = { ...this.status, isOnline: false };
      }
    }
  }

  // --- status ---------------------------------------------------------------

  getStatus(): OfflineSyncStatus {
    return this.status;
  }

  subscribeStatus(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setStatus(patch: Partial<OfflineSyncStatus>) {
    const next = { ...this.status, ...patch };
    if ((Object.keys(patch) as (keyof OfflineSyncStatus)[]).every((key) => next[key] === this.status[key])) {
      return;
    }
    this.status = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  private markOnline() {
    this.setStatus({ isOnline: true });
  }

  private markOffline() {
    this.setStatus({ isOnline: false });
    this.scheduleRetry();
  }

  private scheduleRetry() {
    if (this.retryTimer || typeof window === 'undefined') {
      return;
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.sync();
    }, RETRY_INTERVAL_MS);
  }

  // --- sync -----------------------------------------------------------------

  /**
   * Sends queued writes, then refreshes every collection from the server.
   * Safe to call any time; concurrent calls share one run.
   */
  sync(): Promise<void> {
    if (!this.syncPromise) {
      this.syncPromise = this.performSync()
        .catch((error) => {
          console.error('[Offline] Sync failed:', error);
        })
        .finally(() => {
          this.syncPromise = null;
        });
    }
    return this.syncPromise;
  }

  private async performSync() {
    if (!this.readSession()) {
      return;
    }
    await this.ensureOwner();
    const wasOffline = !this.status.isOnline;
    this.setStatus({ isSyncing: true });

    try {
      const flushed = await this.flushOutbox();
      if (flushed.remaining > 0) {
        this.markOffline();
        return;
      }

      await this.pullAll();
      this.markOnline();
      this.setStatus({ lastSyncAt: new Date().toISOString() });
      // Views only need to reload when this sync may have changed what they show.
      if (wasOffline || flushed.applied > 0 || flushed.rejected > 0) {
        this.setStatus({ syncVersion: this.status.syncVersion + 1, lastRejected: flushed.rejected });
      }
    } catch (error) {
      if (!isOfflineError(error)) {
        throw error;
      }
      this.markOffline();
    } finally {
      this.setStatus({ isSyncing: false });
      if ((await this.store.pendingOperations()).length > 0) {
        this.scheduleRetry();
      }
    }
  }

  private async flushOutbox(): Promise<{ applied: number; remaining: number; rejected: number }> {
    const result = await this.store.flush((operation) => this.replay(operation), {
      isRetryableError: isOfflineError,
      onRejected: (operation, error) => {
        console.warn('[Offline] The server refused a change made offline; dropping it.', operation, error);
      },
    });
    return { applied: result.applied, remaining: result.remaining, rejected: result.rejected.length };
  }

  private async pullAll() {
    await Promise.all([
      this.pullCollection('can_do_list', () => this.remote.canDoList.getAll()),
      this.pullCollection('projects', () => this.remote.projects.getAll({ all: true })),
      this.pullCollection('calendars', () => this.remote.calendars.getAll()),
      this.pullCollection('calendar_events', () => this.remote.calendarEvents.getAll()),
      this.pullCollection('countdowns', () => this.remote.countdowns.getAll()),
      this.pullUserSettings(),
    ]);
  }

  private async pullCollection(collection: OfflineCollection, fetchAll: () => Promise<PaginatedResponse<EncryptedRecord>>) {
    const response = await fetchAll();
    await this.store.replaceCollection(
      collection,
      response.data.map((record) => ({ data: record, id: record.id, updatedAt: record.updated_at })),
    );
  }

  private async pullUserSettings() {
    const response = await this.remote.userSettings.get();
    if (response.data) {
      await this.store.put('user_settings', USER_SETTINGS_ID, response.data);
    }
  }

  /** Sends one queued write to the server. Throws to keep it queued (offline) or have it dropped (refused). */
  private async replay(operation: OfflineOperation) {
    const collection = operation.collection as OfflineCollection;
    const body = operation.body as Record<string, unknown>;

    if (operation.kind === 'delete') {
      const result = (await this.remoteDelete(collection, operation.recordId, body)) as DeleteResult;
      if (result.error && result.status !== 404) {
        throw new ApiError(result.error, result.status ?? null);
      }
      return;
    }

    const response = await this.remoteWrite(collection, operation.kind, body);
    if (response.data) {
      await this.store.put(collection, operation.recordId, response.data, (response.data as EncryptedRecord).updated_at);
    }
  }

  private remoteWrite(
    collection: OfflineCollection,
    kind: 'create' | 'update',
    body: Record<string, unknown>,
  ): Promise<ApiResponse<unknown>> {
    const r = this.remote;
    switch (collection) {
      case 'can_do_list':
        return kind === 'create' ? r.canDoList.create(body as never) : r.canDoList.update(body as never);
      case 'projects':
        return kind === 'create' ? r.projects.create(body as never) : r.projects.update(body as never);
      case 'calendars':
        return kind === 'create' ? r.calendars.create(body as never) : r.calendars.update(body as never);
      case 'calendar_events':
        return kind === 'create' ? r.calendarEvents.create(body as never) : r.calendarEvents.update(body as never);
      case 'countdowns':
        return kind === 'create' ? r.countdowns.create(body as never) : r.countdowns.update(body as never);
      case 'user_settings':
        return r.userSettings.update(body as never);
    }
  }

  private remoteDelete(collection: OfflineCollection, id: string, body: Record<string, unknown>) {
    const r = this.remote;
    switch (collection) {
      case 'can_do_list':
        return r.canDoList.delete(id);
      case 'projects':
        return r.projects.delete(id, { recursive: body.recursive === true });
      case 'calendars':
        return r.calendars.delete(id);
      case 'calendar_events':
        return r.calendarEvents.delete(id);
      case 'countdowns':
        return r.countdowns.delete(id);
      case 'user_settings':
        return Promise.resolve({ error: null });
    }
  }

  /** The local copy belongs to one account: a different sign-in starts from an empty copy. */
  private ensureOwner(): Promise<void> {
    const ownerId = this.readSession()?.user.id;
    if (!ownerId) {
      return Promise.resolve();
    }
    if (!this.ownerChecked) {
      this.ownerChecked = (async () => {
        const storedOwner = await this.store.getMeta<string>(OWNER_META_KEY);
        if (storedOwner !== ownerId) {
          await this.store.clear();
          await this.store.setMeta(OWNER_META_KEY, ownerId);
        }
      })().catch((error) => {
        this.ownerChecked = null;
        throw error;
      });
    }
    return this.ownerChecked;
  }

  // --- generic read/write paths ------------------------------------------

  /** Whether to try the server first: it answered last time and nothing is waiting to be sent before this. */
  private async canWriteDirectly() {
    return this.status.isOnline && !(await this.store.hasPendingOperations());
  }

  private async list<T extends EncryptedRecord>(
    collection: OfflineCollection,
    fetchRemote: () => Promise<PaginatedResponse<T>>,
    options: { replace: boolean; filter?: (record: T) => boolean },
  ): Promise<PaginatedResponse<T>> {
    await this.ensureOwner();
    if (this.status.isOnline && (await this.store.hasPendingOperations())) {
      await this.sync();
    }

    try {
      const response = await fetchRemote();
      if (options.replace) {
        await this.store.replaceCollection(
          collection,
          response.data.map((record) => ({ data: record, id: record.id, updatedAt: record.updated_at })),
        );
      } else {
        for (const record of response.data) {
          await this.store.put(collection, record.id, record, record.updated_at);
        }
      }
      this.markOnline();
      if (!(await this.store.hasPendingOperations(collection))) {
        return response;
      }
    } catch (error) {
      if (!isOfflineError(error)) {
        throw error;
      }
      this.markOffline();
    }

    const records = (await this.store.list<T>(collection)).map((record) => record.data);
    const data = sortLikeServer(collection, options.filter ? records.filter(options.filter) : records);
    return { data, error: null, count: data.length };
  }

  private async getOne<T extends EncryptedRecord>(
    collection: OfflineCollection,
    id: string,
    fetchRemote: () => Promise<ApiResponse<T>>,
  ): Promise<ApiResponse<T>> {
    await this.ensureOwner();
    const hasPending = await this.store.hasPendingOperations(collection, id);

    if (!hasPending) {
      try {
        const response = await fetchRemote();
        if (response.data) {
          await this.store.put(collection, id, response.data, response.data.updated_at);
        }
        this.markOnline();
        return response;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          await this.store.remove(collection, id);
        }
        if (!isOfflineError(error)) {
          throw error;
        }
        this.markOffline();
      }
    }

    const local = await this.store.get<T>(collection, id);
    return local
      ? { data: local.data, error: null, status: 200 }
      : { data: null, error: 'Not available offline', status: 404 };
  }

  private async create<TReq extends { id?: string }, T extends EncryptedRecord>(
    collection: OfflineCollection,
    request: TReq,
    send: (request: TReq) => Promise<ApiResponse<T>>,
    buildLocal: (request: TReq & { id: string }, base: LocalBase) => T,
  ): Promise<ApiResponse<T>> {
    await this.ensureOwner();
    const body = { ...request, id: request.id ?? generateRecordId() };

    if (await this.canWriteDirectly()) {
      try {
        const response = await send(body);
        if (response.data) {
          await this.store.put(collection, body.id, response.data, response.data.updated_at);
        }
        this.markOnline();
        return response;
      } catch (error) {
        if (!isOfflineError(error)) {
          throw error;
        }
        this.markOffline();
      }
    }

    const local = buildLocal(body, this.localBase(body as { wrapped_deks?: WrappedDekPayload[] }));
    await this.store.put(collection, body.id, local, local.updated_at);
    await this.store.enqueue({ body, collection, kind: 'create', recordId: body.id });
    this.scheduleRetry();
    return { data: local, error: null, status: 202 };
  }

  private async update<TReq extends { id: string; wrapped_deks?: WrappedDekPayload[] }, T extends EncryptedRecord>(
    collection: OfflineCollection,
    request: TReq,
    send: (request: TReq) => Promise<ApiResponse<T>>,
    applyLocal: (current: T, request: TReq) => T,
  ): Promise<ApiResponse<T>> {
    await this.ensureOwner();

    if (await this.canWriteDirectly()) {
      try {
        const response = await send(request);
        if (response.data) {
          await this.store.put(collection, request.id, response.data, response.data.updated_at);
        }
        this.markOnline();
        return response;
      } catch (error) {
        if (!isOfflineError(error)) {
          throw error;
        }
        this.markOffline();
      }
    }

    const current = await this.store.get<T>(collection, request.id);
    if (!current) {
      throw new ApiError('This item is not available offline.', 404);
    }
    const updated = {
      ...applyLocal(current.data, request),
      ...this.ciphertextPatch(request),
      updated_at: new Date().toISOString(),
    } as T;
    await this.store.put(collection, request.id, updated, (updated as EncryptedRecord).updated_at);
    await this.store.enqueue({ body: request, collection, kind: 'update', recordId: request.id });
    this.scheduleRetry();
    return { data: updated, error: null, status: 202 };
  }

  private async remove(
    collection: OfflineCollection,
    id: string,
    send: () => Promise<DeleteResult>,
    cascadeLocal: () => Promise<void>,
    body: Record<string, unknown> = {},
  ): Promise<{ error: string | null }> {
    await this.ensureOwner();

    if (await this.canWriteDirectly()) {
      const result = await send();
      if (!result.error || result.status === 404) {
        this.markOnline();
        await this.store.remove(collection, id);
        await cascadeLocal();
        return { error: null };
      }
      if (result.status !== null && result.status !== undefined && ![502, 503, 504].includes(result.status)) {
        return { error: result.error };
      }
      this.markOffline();
    }

    await this.store.remove(collection, id);
    await cascadeLocal();
    // A record that never reached the server needs no delete there, but other
    // queued records may still point at it, so keep its create in that case.
    await this.store.enqueue({ body, collection, kind: 'delete', recordId: id }, { coalesce: collection === 'countdowns' || collection === 'can_do_list' });
    this.scheduleRetry();
    return { error: null };
  }

  // --- local record shapes -----------------------------------------------

  private localBase(request: { wrapped_deks?: WrappedDekPayload[] }): LocalBase {
    const session = this.readSession();
    const now = new Date().toISOString();
    return {
      user_id: session?.user.id ?? '',
      created_at: now,
      updated_at: now,
      wrapped_dek: this.ownWrap(request.wrapped_deks),
    };
  }

  /** The wrap the current principal reads the record with, out of the wraps a write sends for every recipient. */
  private ownWrap(wraps?: WrappedDekPayload[]): WrappedDekPayload | undefined {
    const principalId = this.readSession()?.currentPrincipal?.id;
    return wraps?.find((wrap) => wrap.user_id === principalId);
  }

  private ciphertextPatch(request: {
    algorithm?: string;
    ciphertext_hex?: string;
    nonce_hex?: string;
    version?: number;
    wrapped_deks?: WrappedDekPayload[];
  }) {
    const patch: Record<string, unknown> = {};
    if (request.algorithm && request.ciphertext_hex && request.nonce_hex && request.version !== undefined) {
      patch.algorithm = request.algorithm;
      patch.ciphertext_hex = request.ciphertext_hex;
      patch.nonce_hex = request.nonce_hex;
      patch.version = request.version;
    }
    const ownWrap = this.ownWrap(request.wrapped_deks);
    if (ownWrap) {
      patch.wrapped_dek = ownWrap;
    }
    return patch;
  }

  /** Realtime pushes from other devices keep the local copy current too. */
  private subscribeWithCache<T extends EncryptedRecord>(
    collection: OfflineCollection,
    subscribe: (callback: (payload: RealtimeMessage<T>) => void) => RealtimeSubscription,
    callback: (payload: RealtimeMessage<T>) => void,
  ): RealtimeSubscription {
    return subscribe((payload) => {
      void (async () => {
        const id = payload.new?.id ?? payload.old?.id;
        if (id && (await this.store.hasPendingOperations(collection, id))) {
          // Local changes the server has not seen yet win; the next sync settles it.
          return;
        }
        if (id) {
          if (payload.eventType === 'DELETE') {
            // Hand the full cached record on, so the layers above can decrypt what was removed.
            const cached = await this.store.get<T>(collection, id);
            await this.store.remove(collection, id);
            callback(cached ? { ...payload, old: cached.data } : payload);
            return;
          }
          if (payload.new) {
            await this.store.put(collection, id, payload.new, payload.new.updated_at);
          }
        }
        callback(payload);
      })();
    });
  }

  // --- BackendInterface ----------------------------------------------------

  auth: BackendInterface['auth'] = {
    signUp: (request) => this.remote.auth.signUp(request),
    signIn: async (request) => {
      const response = await this.remote.auth.signIn(request);
      this.ownerChecked = null;
      if (response.session) {
        this.markOnline();
        // An account on older password settings moves to the latest ones now,
        // while the password is at hand and before the app writes anything.
        // Changes queued from an earlier visit go first: they are encrypted
        // for the current key, which the server refuses after the switch.
        await this.sync();
        if (this.remote.auth.upgradeKdf && !(await this.store.hasPendingOperations())) {
          const upgrade = await this.remote.auth.upgradeKdf(request.password).catch((error: unknown) => ({
            upgraded: false,
            error: error instanceof Error ? error.message : String(error),
          }));
          if (upgrade.error) {
            // Not fatal: the account keeps working with its current settings,
            // and the next sign-in tries again.
            console.warn('[OfflineBackend] Could not move the account to the latest password settings:', upgrade.error);
          }
        }
      }
      return response;
    },
    signOut: async () => {
      // Signing out drops the local copy: give queued changes one last chance first.
      if (this.status.isOnline && (await this.store.hasPendingOperations())) {
        await this.sync();
      }
      const result = await this.remote.auth.signOut();
      this.ownerChecked = null;
      await this.store.clear();
      return result;
    },
    deleteAccount: async () => {
      if (!this.remote.auth.deleteAccount) {
        return { error: 'Deleting the account is not supported by this backend' };
      }
      const result = await this.remote.auth.deleteAccount();
      if (!result.error) {
        // Nothing left to sync to: queued changes go with the local copy.
        this.ownerChecked = null;
        await this.store.clear();
      }
      return result;
    },
    getSession: () => this.remote.auth.getSession(),
    getUser: () => this.remote.auth.getUser(),
    updatePassword: async (request) => {
      // Queued changes are encrypted for the current password's key; after the
      // change the server refuses them, so they have to reach it first.
      if (await this.store.hasPendingOperations()) {
        await this.sync();
      }
      if (await this.store.hasPendingOperations()) {
        return { error: UNSAVED_CHANGES };
      }
      const result = await this.remote.auth.updatePassword(request);
      if (!result.error) {
        void this.sync();
      }
      return result;
    },
    getRecoveryStatus: async () => this.remote.auth.getRecoveryStatus?.() ?? null,
    setRecoveryKey: async (password, recoveryKey) =>
      this.remote.auth.setRecoveryKey?.(password, recoveryKey) ?? { error: RECOVERY_UNSUPPORTED },
    revealRecoveryKey: async (password) =>
      this.remote.auth.revealRecoveryKey?.(password) ?? { recoveryKey: null, error: RECOVERY_UNSUPPORTED },
    removeRecoveryKey: async (password) =>
      this.remote.auth.removeRecoveryKey?.(password) ?? { error: RECOVERY_UNSUPPORTED },
    recoverAccount: async (request) => {
      if (!this.remote.auth.recoverAccount) {
        return { error: RECOVERY_UNSUPPORTED };
      }
      const result = await this.remote.auth.recoverAccount({
        ...request,
        // As at sign-in: changes queued from an earlier visit are encrypted
        // for the old key, which the server refuses after the change.
        beforePasswordChange: async () => {
          this.ownerChecked = null;
          this.markOnline();
          await this.sync();
          if (await this.store.hasPendingOperations()) {
            throw new Error(UNSAVED_CHANGES);
          }
        },
      });
      this.ownerChecked = null;
      return result;
    },
    onAuthStateChange: (callback) => this.remote.auth.onAuthStateChange(callback),
    refreshLinkedPrincipals: async () => this.remote.auth.refreshLinkedPrincipals?.() ?? [],
    upgradeKdf: async (password) => this.remote.auth.upgradeKdf?.(password) ?? { upgraded: false, error: null },
    getEntitlement: async () => {
      if (!this.remote.auth.getEntitlement) {
        throw new Error('Plans are not supported by this backend');
      }
      return this.remote.auth.getEntitlement();
    },
    createHandover: async (encryptedPayload) => {
      if (!this.remote.auth.createHandover) {
        throw new Error('Session handover is not supported by this backend');
      }
      return this.remote.auth.createHandover(encryptedPayload);
    },
    signInWithHandover: async (code, unsealCryptKey, confirmAccount) => {
      if (!this.remote.auth.signInWithHandover) {
        return { session: null, user: null, error: 'Session handover is not supported by this backend' };
      }
      const response = await this.remote.auth.signInWithHandover(code, unsealCryptKey, confirmAccount);
      this.ownerChecked = null;
      if (response.session) {
        this.markOnline();
        void this.sync();
      }
      return response;
    },
  };

  canDoList: BackendInterface['canDoList'] = {
    getAll: (options?: QueryOptions) =>
      this.list<CanDoItemEncrypted>('can_do_list', () => this.remote.canDoList.getAll(options), {
        replace: !options?.limit && !options?.offset,
      }),
    getById: (id) => this.getOne<CanDoItemEncrypted>('can_do_list', id, () => this.remote.canDoList.getById(id)),
    create: (request: CreateCanDoItemRequest) =>
      this.create('can_do_list', request, (body) => this.remote.canDoList.create(body), (body, base): CanDoItemEncrypted => ({
        ...base,
        id: body.id,
        project_id: body.project_id,
        display_order: body.display_order ?? 0,
        algorithm: body.algorithm,
        ciphertext_hex: body.ciphertext_hex,
        nonce_hex: body.nonce_hex,
        version: body.version,
      })),
    update: (request: UpdateCanDoItemRequest) =>
      this.update<UpdateCanDoItemRequest, CanDoItemEncrypted>('can_do_list', request, (body) => this.remote.canDoList.update(body), (current, body) => ({
        ...current,
        project_id: body.project_id === undefined ? current.project_id : (body.project_id ?? undefined),
        display_order: body.display_order ?? current.display_order,
      })),
    delete: (id) =>
      this.remove('can_do_list', id, () => this.remote.canDoList.delete(id), async () => {}),
    subscribe: (callback) =>
      this.subscribeWithCache('can_do_list', (cb) => this.remote.canDoList.subscribe(cb), callback),
  };

  projects: BackendInterface['projects'] = {
    getAll: (options?: QueryOptions) =>
      this.list<ProjectEncrypted>('projects', () => this.remote.projects.getAll(options), {
        // Without `all` the server only returns top-level projects: keep the rest of the copy.
        replace: !!options?.all && !options?.limit && !options?.offset,
        filter: options?.all ? undefined : (project) => !project.parent_id,
      }),
    getById: (id) => this.getOne<ProjectEncrypted>('projects', id, () => this.remote.projects.getById(id)),
    create: (request: CreateProjectRequest) =>
      this.create('projects', request, (body) => this.remote.projects.create(body), (body, base): ProjectEncrypted => ({
        ...base,
        id: body.id,
        parent_id: body.parent_id,
        display_order: body.display_order,
        is_collapsed: body.is_collapsed ?? false,
        algorithm: body.algorithm,
        ciphertext_hex: body.ciphertext_hex,
        nonce_hex: body.nonce_hex,
        version: body.version,
      })),
    update: (request: UpdateProjectRequest) =>
      this.update<UpdateProjectRequest, ProjectEncrypted>('projects', request, (body) => this.remote.projects.update(body), (current, body) => ({
        ...current,
        parent_id: body.parent_id === null ? undefined : (body.parent_id ?? current.parent_id),
        display_order: body.display_order ?? current.display_order,
        is_collapsed: body.is_collapsed ?? current.is_collapsed,
      })),
    delete: (id, options) =>
      this.remove(
        'projects',
        id,
        () => this.remote.projects.delete(id, options),
        () => this.cascadeProjectDelete(id, options?.recursive === true),
        { recursive: options?.recursive === true },
      ),
    subscribe: (callback) =>
      this.subscribeWithCache('projects', (cb) => this.remote.projects.subscribe(cb), callback),
  };

  calendars: BackendInterface['calendars'] = {
    getAll: (options?: QueryOptions) =>
      this.list<CalendarEncrypted>('calendars', () => this.remote.calendars.getAll(options), {
        replace: !options?.limit && !options?.offset,
      }),
    getById: (id) => this.getOne<CalendarEncrypted>('calendars', id, () => this.remote.calendars.getById(id)),
    create: (request: CreateCalendarRequest) =>
      this.create('calendars', request, (body) => this.remote.calendars.create(body), (body, base): CalendarEncrypted => ({
        ...base,
        id: body.id,
        is_default: body.is_default,
        algorithm: body.algorithm,
        ciphertext_hex: body.ciphertext_hex,
        nonce_hex: body.nonce_hex,
        version: body.version,
      })),
    update: (request: UpdateCalendarRequest) =>
      this.update<UpdateCalendarRequest, CalendarEncrypted>('calendars', request, (body) => this.remote.calendars.update(body), (current, body) => ({
        ...current,
        is_default: body.is_default ?? current.is_default,
      })),
    delete: (id) => this.remove('calendars', id, () => this.remote.calendars.delete(id), async () => {}),
    subscribe: (callback) =>
      this.subscribeWithCache('calendars', (cb) => this.remote.calendars.subscribe(cb), callback),
  };

  calendarEvents: BackendInterface['calendarEvents'] = {
    getAll: (options?: QueryOptions) =>
      this.list<CalendarEventEncrypted>('calendar_events', () => this.remote.calendarEvents.getAll(options), {
        replace: !options?.limit && !options?.offset,
      }),
    // Event dates are encrypted, so a range can only be filtered after decryption: same as getAll.
    getByDateRange: () => this.calendarEvents.getAll(),
    getById: (id) =>
      this.getOne<CalendarEventEncrypted>('calendar_events', id, () => this.remote.calendarEvents.getById(id)),
    create: (request: CreateCalendarEventRequest) =>
      this.create('calendar_events', request, (body) => this.remote.calendarEvents.create(body), (body, base): CalendarEventEncrypted => ({
        ...base,
        id: body.id,
        algorithm: body.algorithm,
        ciphertext_hex: body.ciphertext_hex,
        nonce_hex: body.nonce_hex,
        version: body.version,
      })),
    update: (request: UpdateCalendarEventRequest) =>
      this.update<UpdateCalendarEventRequest, CalendarEventEncrypted>('calendar_events', request, (body) => this.remote.calendarEvents.update(body), (current) => ({ ...current })),
    delete: (id) =>
      this.remove('calendar_events', id, () => this.remote.calendarEvents.delete(id), async () => {
        // The server deletes an event's countdowns with it.
        for (const countdown of await this.store.list<CountdownEncrypted>('countdowns')) {
          if (countdown.data.event_id === id) {
            await this.store.remove('countdowns', countdown.id);
          }
        }
      }),
    subscribe: (callback) =>
      this.subscribeWithCache('calendar_events', (cb) => this.remote.calendarEvents.subscribe(cb), callback),
  };

  countdowns: BackendInterface['countdowns'] = {
    getAll: (options?: QueryOptions) =>
      this.list<CountdownEncrypted>('countdowns', () => this.remote.countdowns.getAll(options), {
        replace: !options?.limit && !options?.offset,
      }),
    getById: (id) => this.getOne<CountdownEncrypted>('countdowns', id, () => this.remote.countdowns.getById(id)),
    create: (request: CreateCountdownRequest) =>
      this.create('countdowns', request, (body) => this.remote.countdowns.create(body), (body, base): CountdownEncrypted => ({
        ...base,
        id: body.id,
        event_id: body.event_id,
        algorithm: body.algorithm,
        ciphertext_hex: body.ciphertext_hex,
        nonce_hex: body.nonce_hex,
        version: body.version,
      })),
    update: (request: UpdateCountdownRequest) =>
      this.update<UpdateCountdownRequest, CountdownEncrypted>('countdowns', request, (body) => this.remote.countdowns.update(body), (current, body) => ({
        ...current,
        event_id: body.event_id ?? current.event_id,
      })),
    delete: (id) => this.remove('countdowns', id, () => this.remote.countdowns.delete(id), async () => {}),
    subscribe: (callback) =>
      this.subscribeWithCache('countdowns', (cb) => this.remote.countdowns.subscribe(cb), callback),
  };

  userSettings: BackendInterface['userSettings'] = {
    get: async (): Promise<ApiResponse<UserSettingsEncrypted>> => {
      await this.ensureOwner();
      if (!(await this.store.hasPendingOperations('user_settings'))) {
        try {
          const response = await this.remote.userSettings.get();
          if (response.data) {
            await this.store.put('user_settings', USER_SETTINGS_ID, response.data);
          }
          this.markOnline();
          return response;
        } catch (error) {
          if (!isOfflineError(error)) {
            throw error;
          }
          this.markOffline();
        }
      }
      const local = await this.store.get<UserSettingsEncrypted>('user_settings', USER_SETTINGS_ID);
      return { data: local?.data ?? null, error: null, status: local ? 200 : 404 };
    },
    update: async (request: UpdateUserSettingsRequest): Promise<ApiResponse<UserSettingsEncrypted>> => {
      await this.ensureOwner();
      if (await this.canWriteDirectly()) {
        try {
          const response = await this.remote.userSettings.update(request);
          if (response.data) {
            await this.store.put('user_settings', USER_SETTINGS_ID, response.data);
          }
          this.markOnline();
          return response;
        } catch (error) {
          if (!isOfflineError(error)) {
            throw error;
          }
          this.markOffline();
        }
      }
      const local: UserSettingsEncrypted = {
        algorithm: request.algorithm,
        ciphertext_hex: request.ciphertext_hex,
        nonce_hex: request.nonce_hex,
        version: request.version,
        wrapped_dek: this.ownWrap(request.wrapped_deks),
      };
      await this.store.put('user_settings', USER_SETTINGS_ID, local);
      await this.store.enqueue({ body: request, collection: 'user_settings', kind: 'update', recordId: USER_SETTINGS_ID });
      this.scheduleRetry();
      return { data: local, error: null, status: 202 };
    },
  };

  // Account administration needs the server; these are not available offline.
  get apiUsers() {
    return this.remote.apiUsers;
  }

  get dataManagement() {
    return this.remote.dataManagement;
  }

  // --- cascades --------------------------------------------------------------

  /** Mirrors the server: sub-projects go with their parent; tasks are deleted (recursive) or move to the inbox. */
  private async cascadeProjectDelete(rootId: string, recursive: boolean) {
    const projects = (await this.store.list<ProjectEncrypted>('projects')).map((record) => record.data);
    const removed = new Set([rootId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const project of projects) {
        if (project.parent_id && removed.has(project.parent_id) && !removed.has(project.id)) {
          removed.add(project.id);
          grew = true;
        }
      }
    }

    for (const id of removed) {
      await this.store.remove('projects', id);
    }
    for (const task of await this.store.list<CanDoItemEncrypted>('can_do_list')) {
      if (task.data.project_id && removed.has(task.data.project_id)) {
        if (recursive) {
          await this.store.remove('can_do_list', task.id);
        } else {
          await this.store.put('can_do_list', task.id, { ...task.data, project_id: undefined }, task.updatedAt);
        }
      }
    }
  }
}

type LocalBase = {
  user_id: string;
  created_at: string;
  updated_at: string;
  wrapped_dek?: WrappedDekPayload;
};

/** The order the server's list endpoints use, so offline answers look the same. */
function sortLikeServer<T>(collection: OfflineCollection, records: T[]): T[] {
  const rows = records as unknown as { display_order?: number; created_at?: string }[];
  const byCreated = (a: { created_at?: string }, b: { created_at?: string }) =>
    (a.created_at ?? '').localeCompare(b.created_at ?? '');
  const sorted = [...rows];

  switch (collection) {
    case 'can_do_list':
      sorted.sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0) || byCreated(b, a));
      break;
    case 'projects':
      sorted.sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0) || byCreated(a, b));
      break;
    default:
      sorted.sort(byCreated);
  }
  return sorted as unknown as T[];
}

function readStoredSession(): AuthSession | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem('auth_session');
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}
