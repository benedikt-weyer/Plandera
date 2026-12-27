/**
 * @jest-environment node
 *
 * The encrypted export has to stay encrypted and has to open again.
 * Node environment for the crypto library, as in encryption.test.ts.
 */
const mockBackend: any = {};
const mockCryptKey: { current: any } = { current: null };

jest.mock('@/utils/api/backend-interface', () => ({ getBackend: () => mockBackend }));
jest.mock('@/utils/cryptography/encryption', () => ({
  ...jest.requireActual('@/utils/cryptography/encryption'),
  getStoredCryptKey: () => mockCryptKey.current,
}));

import {
  decryptExportedData,
  exportUserData,
  importUserData,
  isDecryptedExport,
  isImportableRecord,
  type ExportedData,
} from '@/app/settings/api';
import {
  createPasswordSalt,
  deriveCredentials,
  encryptRecordForRecipients,
  ownKekPublicKey,
} from '@/utils/cryptography/encryption';

const OWNER = '11111111-1111-4111-8111-111111111111';
const stamps = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', user_id: OWNER };

const list = (data: any[]) => async () => ({ data, error: null, count: data.length });

describe('encrypted export', () => {
  let otherCryptKey: any;
  let ownCryptKey: any;

  /** A record as the backend returns it: ciphertext plus this principal's wrapped key. */
  async function stored(table: any, id: string, data: unknown, clear: object = {}) {
    const { wrapped_deks, ...ciphertext } = await encryptRecordForRecipients(
      data,
      { [OWNER]: await ownKekPublicKey(ownCryptKey) },
      { table, id },
    );
    return { id, ...stamps, ...clear, ...ciphertext, wrapped_dek: wrapped_deks[0] };
  }

  beforeAll(async () => {
    const salt = await createPasswordSalt();
    ownCryptKey = (await deriveCredentials('a@example.com', 'a long password', salt)).cryptKey;
    otherCryptKey = (await deriveCredentials('b@example.com', 'another password', salt)).cryptKey;
  });

  beforeEach(async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockCryptKey.current = ownCryptKey;
    const task = await stored('can_do_list', 'task-1', { content: 'Secret task', completed: false, duration_minutes: 30 }, { project_id: 'project-1', display_order: 3 });
    const project = await stored('projects', 'project-1', { name: 'Secret project' }, { display_order: 2, is_collapsed: true });
    const calendar = await stored('calendars', 'calendar-1', { name: 'Secret calendar', is_visible: true }, { is_default: true });
    const event = await stored('calendar_events', 'event-1', {
      title: 'Secret event',
      start_time: '2026-01-05T10:00:00Z',
      end_time: '2026-01-05T11:00:00Z',
      all_day: false,
      calendar_id: 'calendar-1',
    });
    const countdown = await stored('countdowns', 'countdown-1', { target: 'start' }, { event_id: 'event-1' });
    Object.assign(mockBackend, {
      auth: { getUser: async () => ({ data: { user: { id: OWNER } }, error: null }) },
      canDoList: { getAll: list([task]) },
      projects: { getAll: list([project]) },
      calendars: { getAll: list([calendar]) },
      calendarEvents: { getAll: list([event]) },
      countdowns: { getAll: list([countdown]) },
      userSettings: { get: async () => ({ data: await stored('user_settings', OWNER, { language: 'de' }), error: null }) },
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it('holds no readable content', async () => {
    const file = JSON.stringify(await exportUserData());
    expect(file).not.toContain('Secret');
    expect(file).toContain('ciphertext_hex');
  });

  it('opens again with everything in it', async () => {
    const file = JSON.parse(JSON.stringify(await exportUserData())) as ExportedData;
    expect(isDecryptedExport(file)).toBe(false);
    expect(isImportableRecord(file.data.can_do_list[0])).toBe(true);

    const decrypted = await decryptExportedData(file);
    expect(isDecryptedExport(decrypted)).toBe(true);
    expect(decrypted.skipped).toBeUndefined();
    expect(decrypted.data.tasks[0]).toMatchObject({ content: 'Secret task', projectId: 'project-1', displayOrder: 3, estimatedDuration: 30 });
    expect(decrypted.data.projects[0]).toMatchObject({ name: 'Secret project', order: 2, isCollapsed: true });
    expect(decrypted.data.calendars[0]).toMatchObject({ name: 'Secret calendar', isDefault: true });
    expect(decrypted.data.calendarEvents[0]).toMatchObject({ title: 'Secret event', calendarId: 'calendar-1' });
    expect(decrypted.data.countdowns[0]).toMatchObject({ event_id: 'event-1', target: 'start' });
    expect(decrypted.data.userSettings).toMatchObject({ language: 'de' });
  });

  it('counts records it cannot open instead of dropping them silently', async () => {
    const file = await exportUserData();
    delete (file.data.can_do_list[0] as any).wrapped_dek;
    const decrypted = await decryptExportedData(file);
    expect(decrypted.data.tasks).toEqual([]);
    expect(decrypted.skipped).toBe(1);
  });

  it('refuses to import a file of another account', async () => {
    const file = await exportUserData();
    mockCryptKey.current = otherCryptKey;
    await expect(importUserData(file)).rejects.toThrow('another account');
  });

  it('fails when a part of the data cannot be loaded', async () => {
    mockBackend.calendarEvents.getAll = async () => ({ data: [], error: 'server error', count: 0 });
    await expect(exportUserData()).rejects.toThrow('server error');
  });

  it('still reads version 1.0 files, whose records were readable', async () => {
    const old = {
      version: '1.0',
      timestamp: '',
      userId: OWNER,
      data: {
        can_do_list: [{ id: 't', ...stamps, content: 'Old task', completed: true }],
        projects: [{ id: 'p', ...stamps, name: 'Old project', order: 4, collapsed: true }],
        calendars: [],
        calendar_events: [],
        countdowns: [],
      },
    } as unknown as ExportedData;
    expect(isImportableRecord(old.data.can_do_list[0])).toBe(true);
    const { data, skipped } = await decryptExportedData(old);
    expect(skipped).toBeUndefined();
    expect(data.tasks[0]).toMatchObject({ content: 'Old task', completed: true });
    expect(data.projects[0]).toMatchObject({ name: 'Old project', order: 4, isCollapsed: true });
  });
});
