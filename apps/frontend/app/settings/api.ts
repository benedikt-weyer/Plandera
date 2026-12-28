'use client';

import { getBackend } from '@/utils/api/backend-interface';
import { getDecryptedBackend } from '@/utils/api/decrypted-backend';
import { decryptRecord, getStoredCryptKey } from '@/utils/cryptography/encryption';
import {
  CanDoItemDecrypted,
  CanDoItemEncrypted,
  ProjectDecrypted,
  ProjectEncrypted,
  CalendarDecrypted,
  CalendarEncrypted,
  CalendarEventDecrypted,
  CalendarEventEncrypted,
  CountdownDecrypted,
  CountdownEncrypted,
  UserSettingsDecrypted,
  UserSettingsEncrypted
} from '@/utils/api/types';

/**
 * The encrypted export: every record as the server stores it, with its key
 * wrapped for the account. Only the same account with the same password can
 * open it. Version "1.0" files hold readable records instead, because of a
 * fault in the exporter; decryptExportedData still reads them.
 */
export interface ExportedData {
  version: string;
  timestamp: string;
  userId: string;
  data: {
    can_do_list: CanDoItemEncrypted[];
    projects: ProjectEncrypted[];
    calendars: CalendarEncrypted[];
    calendar_events: CalendarEventEncrypted[];
    countdowns: CountdownEncrypted[];
    user_settings?: UserSettingsEncrypted;
  };
}

/** Whether a parsed file is the readable format (DecryptedExportData). */
export function isDecryptedExport(file: ExportedData | DecryptedExportData): file is DecryptedExportData {
  return Array.isArray((file as DecryptedExportData).data?.tasks);
}

/** Whether a record of an ExportedData file has everything needed to read it. */
export function isImportableRecord(record: any): boolean {
  return record.ciphertext_hex ? !!record.wrapped_dek : [record.content, record.name, record.title].some(Boolean);
}

// Domain-specific extensions for export/import
export interface DecryptedTask extends Omit<CanDoItemDecrypted, 'created_at' | 'updated_at' | 'project_id' | 'display_order'> {
  estimatedDuration?: number;
  impact?: number;
  urgency?: number;
  dueDate?: string;
  blockedBy?: string;
  projectId?: string;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface DecryptedProject extends Omit<ProjectDecrypted, 'created_at' | 'updated_at' | 'parent_id' | 'collapsed'> {
  parentId?: string;
  isCollapsed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DecryptedCalendar extends Omit<CalendarDecrypted, 'created_at' | 'updated_at' | 'is_visible' | 'is_default' | 'ics_url' | 'last_sync'> {
  isVisible?: boolean;
  isDefault?: boolean;
  icsUrl?: string;
  lastSync?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DecryptedCalendarEvent extends Omit<CalendarEventDecrypted, 'created_at' | 'updated_at' | 'start_time' | 'end_time' | 'all_day' | 'calendar_id'> {
  startTime: string;
  endTime: string;
  isAllDay?: boolean;
  calendarId?: string;
  recurrencePattern?: {
    frequency: string;
    endDate?: string;
    interval?: number;
    daysOfWeek?: number[];
  };
  createdAt: string;
  updatedAt: string;
}

export interface DecryptedCountdown extends Omit<CountdownDecrypted, 'created_at' | 'updated_at'> {
  createdAt: string;
  updatedAt: string;
}

export interface DecryptedExportData {
  version: string;
  timestamp: string;
  userId: string;
  data: {
    tasks: DecryptedTask[];
    projects: DecryptedProject[];
    calendars: DecryptedCalendar[];
    calendarEvents: DecryptedCalendarEvent[];
    countdowns: DecryptedCountdown[];
    userSettings?: UserSettingsDecrypted;
    profile?: any;
  };
  /** Records that could not be decrypted and are missing from `data`. */
  skipped?: number;
}

// Decrypt a raw (ciphertext) export into plaintext form, mirroring the fields each
// resource actually stores encrypted (see DecryptedBackendImpl's decrypt* methods).
export async function decryptExportedData(rawData: ExportedData): Promise<DecryptedExportData> {
  const cryptKey = getStoredCryptKey();
  if (!cryptKey) {
    throw new Error('Encryption key not available. User must be logged in.');
  }

  // Records are bound to their table and id (see decryptRecord); the
  // settings record's id is the owner's user id.
  let skipped = 0;
  const decryptItem = async (item: any, table: string, id: string = item.id): Promise<any | null> => {
    // A readable record of a version "1.0" file (see ExportedData).
    if (!('ciphertext_hex' in item)) return item;
    try {
      if (!item.wrapped_dek) {
        throw new Error('No key for this record.');
      }
      return await decryptRecord(item, item.wrapped_dek, cryptKey, { table, id });
    } catch (error) {
      console.error(`Failed to decrypt a ${table} record:`, error);
      skipped += 1;
      return null;
    }
  };

  const tasks: DecryptedTask[] = (await Promise.all((rawData.data.can_do_list || [])
    .map(async (task: any) => {
      const decrypted = await decryptItem(task, 'can_do_list');
      if (!decrypted) return null;
      return {
        id: task.id,
        content: decrypted.content,
        description: decrypted.description,
        completed: decrypted.completed,
        estimatedDuration: decrypted.duration_minutes,
        impact: decrypted.impact,
        urgency: decrypted.urgency,
        dueDate: decrypted.due_date,
        blockedBy: decrypted.blocked_by,
        tags: decrypted.tags,
        my_day: decrypted.my_day,
        parent_task_id: decrypted.parent_task_id,
        allowed_from_date: decrypted.allowed_from_date,
        allowed_weekdays: decrypted.allowed_weekdays,
        allowed_time_start: decrypted.allowed_time_start,
        allowed_time_end: decrypted.allowed_time_end,
        import_uid: decrypted.import_uid,
        projectId: task.project_id,
        displayOrder: task.display_order ?? 0,
        createdAt: task.created_at,
        updatedAt: task.updated_at,
        user_id: task.user_id,
      };
    })))
    .filter((task): task is NonNullable<typeof task> => task !== null);

  const projects: DecryptedProject[] = (await Promise.all((rawData.data.projects || [])
    .map(async (project: any) => {
      const decrypted = await decryptItem(project, 'projects');
      if (!decrypted) return null;
      return {
        id: project.id,
        name: decrypted.name,
        description: decrypted.description,
        color: decrypted.color,
        parentId: project.parent_id,
        order: project.display_order ?? decrypted.order ?? 0,
        isCollapsed: project.is_collapsed ?? decrypted.collapsed ?? false,
        createdAt: project.created_at,
        updatedAt: project.updated_at,
        user_id: project.user_id,
      };
    })))
    .filter((project): project is NonNullable<typeof project> => project !== null);

  const calendars: DecryptedCalendar[] = (await Promise.all((rawData.data.calendars || [])
    .map(async (calendar: any) => {
      const decrypted = await decryptItem(calendar, 'calendars');
      if (!decrypted) return null;
      return {
        id: calendar.id,
        name: decrypted.name,
        color: decrypted.color,
        isVisible: decrypted.is_visible ?? true,
        isDefault: calendar.is_default,
        type: decrypted.type || 'regular',
        icsUrl: decrypted.ics_url,
        lastSync: decrypted.last_sync,
        createdAt: calendar.created_at,
        updatedAt: calendar.updated_at,
        user_id: calendar.user_id,
      };
    })))
    .filter((calendar): calendar is NonNullable<typeof calendar> => calendar !== null);

  const calendarEvents: DecryptedCalendarEvent[] = (await Promise.all((rawData.data.calendar_events || [])
    .map(async (event: any) => {
      const decrypted = await decryptItem(event, 'calendar_events');
      if (!decrypted) return null;

      let recurrencePattern = undefined;
      if (decrypted.recurrence_rule) {
        try {
          const rule = JSON.parse(decrypted.recurrence_rule);
          if (rule.frequency && rule.frequency !== 'none') {
            recurrencePattern = {
              frequency: rule.frequency,
              interval: rule.interval || 1,
              endDate: rule.end_date,
              daysOfWeek: rule.days_of_week,
            };
          }
        } catch (error) {
          console.error('Failed to parse recurrence rule:', error);
        }
      }

      return {
        id: event.id,
        title: decrypted.title,
        description: decrypted.description,
        location: decrypted.location,
        startTime: decrypted.start_time,
        endTime: decrypted.end_time,
        isAllDay: decrypted.all_day,
        recurrence_rule: decrypted.recurrence_rule,
        recurrencePattern,
        recurrence_exception: decrypted.recurrence_exception,
        calendarId: decrypted.calendar_id,
        is_group_event: decrypted.is_group_event,
        is_task_reservation_space: decrypted.is_task_reservation_space,
        parent_group_event_id: decrypted.parent_group_event_id,
        task_id: decrypted.task_id,
        import_uid: decrypted.import_uid,
        reminder: decrypted.reminder,
        createdAt: event.created_at,
        updatedAt: event.updated_at,
        user_id: event.user_id,
      };
    })))
    .filter((event): event is NonNullable<typeof event> => event !== null);

  const countdowns: DecryptedCountdown[] = (await Promise.all((rawData.data.countdowns || [])
    .map(async (countdown: any) => {
      const decrypted = await decryptItem(countdown, 'countdowns');
      if (!decrypted) return null;
      return {
        id: countdown.id,
        event_id: countdown.event_id,
        target: decrypted.target,
        task_id: decrypted.task_id,
        createdAt: countdown.created_at,
        updatedAt: countdown.updated_at,
        user_id: countdown.user_id,
      };
    })))
    .filter((countdown): countdown is NonNullable<typeof countdown> => countdown !== null);

  const userSettings: UserSettingsDecrypted | undefined = rawData.data.user_settings
    ? (await decryptItem(rawData.data.user_settings, 'user_settings', rawData.userId)) || undefined
    : undefined;

  return {
    version: rawData.version,
    timestamp: rawData.timestamp,
    userId: rawData.userId,
    data: {
      tasks,
      projects,
      calendars,
      calendarEvents,
      countdowns,
      userSettings,
      profile: undefined,
    },
    ...(skipped > 0 ? { skipped } : {}),
  };
}

// Export all user data, still encrypted (see ExportedData)
export async function exportUserData(): Promise<ExportedData> {
  try {
    const rawBackend = getBackend();

    // Use the backend's data management export method if available
    if (rawBackend.dataManagement?.exportUserData) {
      return await rawBackend.dataManagement.exportUserData();
    }
    
    // Fallback to direct implementation
    const { data: { user } } = await rawBackend.auth.getUser();
    if (!user) {
      throw new Error('User not authenticated');
    }

    // The raw backend: it returns the records as the server stores them.
    const [canDoListResult, projectsResult, calendarsResult, calendarEventsResult, countdownsResult, userSettingsResult] = await Promise.all([
      rawBackend.canDoList.getAll(),
      rawBackend.projects.getAll({ all: true }), // Get all projects including children
      rawBackend.calendars.getAll(),
      rawBackend.calendarEvents.getAll(),
      rawBackend.countdowns.getAll(),
      rawBackend.userSettings.get(),
    ]);

    // Never write a file that silently lacks a part of the data.
    const failed = [canDoListResult, projectsResult, calendarsResult, calendarEventsResult, countdownsResult, userSettingsResult]
      .find((result) => result.error);
    if (failed) {
      throw new Error(failed.error!);
    }

    return {
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      userId: user.id,
      data: {
        can_do_list: canDoListResult.data || [],
        projects: projectsResult.data || [],
        calendars: calendarsResult.data || [],
        calendar_events: calendarEventsResult.data || [],
        countdowns: countdownsResult.data || [],
        // Without saved settings the server answers with an empty record.
        user_settings: userSettingsResult.data?.ciphertext_hex ? userSettingsResult.data : undefined,
      },
    };
  } catch (error) {
    console.error('Failed to export user data:', error);
    throw error;
  }
}

// Import (encrypted-format) user data: decrypt it with the current session's key, then
// run it through the same ID-remapping importer as the decrypted format. Returns how many
// records could not be decrypted; if that is all of them, nothing is imported.
export async function importUserData(data: ExportedData): Promise<number> {
  const decrypted = await decryptExportedData(data);
  const { tasks, projects, calendars, calendarEvents, countdowns } = decrypted.data;
  const readable = tasks.length + projects.length + calendars.length + calendarEvents.length + countdowns.length;
  if (decrypted.skipped && readable === 0) {
    throw new Error('This file belongs to another account or was made before you changed your password.');
  }
  await importDecryptedUserData(decrypted);
  return decrypted.skipped ?? 0;
}

// Clear all user data
export async function clearAllUserData(): Promise<void> {
  try {
    const rawBackend = getBackend();

    // Use the backend's data management clear method if available
    if (rawBackend.dataManagement?.clearAllUserData) {
      return await rawBackend.dataManagement.clearAllUserData();
    }

    // Fallback to direct implementation
    // Get all data first
    const [canDoListResult, projectsResult, calendarsResult, calendarEventsResult] = await Promise.all([
      rawBackend.canDoList.getAll(),
      rawBackend.projects.getAll({ all: true }), // Get all projects including children
      rawBackend.calendars.getAll(),
      rawBackend.calendarEvents.getAll(),
    ]);

    // Delete in reverse order (children first, then parents)
    
    // Delete calendar events
    if (calendarEventsResult.data) {
      for (const event of calendarEventsResult.data) {
        await rawBackend.calendarEvents.delete(event.id);
      }
    }

    // Delete calendars
    if (calendarsResult.data) {
      for (const calendar of calendarsResult.data) {
        await rawBackend.calendars.delete(calendar.id);
      }
    }

    // Delete can-do list items
    if (canDoListResult.data) {
      for (const task of canDoListResult.data) {
        await rawBackend.canDoList.delete(task.id);
      }
    }

    // Delete projects
    if (projectsResult.data) {
      for (const project of projectsResult.data) {
        await rawBackend.projects.delete(project.id);
      }
    }
  } catch (error) {
    console.error('Failed to clear user data:', error);
    throw error;
  }
}

// Import decrypted user data: recreate every record through the decrypted backend (which
// handles encryption itself), remapping old IDs to the freshly created ones as we go so
// relationships between records (project nesting, task blocking, event->calendar links,
// countdown->event links, etc.) survive the round trip instead of pointing at IDs that no
// longer exist.
export async function importDecryptedUserData(data: DecryptedExportData): Promise<void> {
  const backend = getDecryptedBackend();

  const projectIdMap = new Map<string, string>();
  const taskIdMap = new Map<string, string>();
  const calendarIdMap = new Map<string, string>();
  const eventIdMap = new Map<string, string>();

  // Projects: create first without parent_id (parent may not exist yet), then wire up
  // parent/child relationships once every project has a new id.
  for (const project of data.data.projects) {
    const result = await backend.projects.create({
      name: project.name,
      description: project.description,
      color: project.color,
      order: project.order,
      collapsed: project.isCollapsed,
    });
    if (result.data) projectIdMap.set(project.id, result.data.id);
  }
  for (const project of data.data.projects) {
    const newId = projectIdMap.get(project.id);
    if (!newId || !project.parentId) continue;
    const newParentId = projectIdMap.get(project.parentId);
    if (newParentId) {
      await backend.projects.update({ id: newId, parent_id: newParentId });
    }
  }

  // Tasks without any content (legacy records that only kept e.g. `completed`) have
  // nothing to restore and would show up as blank rows, so they are skipped.
  const tasks = data.data.tasks.filter((task) => typeof task.content === 'string' && task.content.length > 0);

  // Tasks: create with project_id already remapped; blocking/subtask relationships are
  // wired up afterward since they can reference tasks created later in the same import.
  for (const task of tasks) {
    const result = await backend.canDoList.create({
      content: task.content,
      description: task.description,
      completed: task.completed,
      due_date: task.dueDate,
      impact: task.impact,
      urgency: task.urgency,
      tags: task.tags,
      duration_minutes: task.estimatedDuration,
      my_day: task.my_day,
      allowed_from_date: task.allowed_from_date,
      allowed_weekdays: task.allowed_weekdays,
      allowed_time_start: task.allowed_time_start,
      allowed_time_end: task.allowed_time_end,
      import_uid: task.import_uid,
      project_id: task.projectId ? projectIdMap.get(task.projectId) : undefined,
      display_order: task.displayOrder,
    });
    if (result.data) taskIdMap.set(task.id, result.data.id);
  }
  for (const task of tasks) {
    const newId = taskIdMap.get(task.id);
    if (!newId) continue;
    const updates: { id: string; blocked_by?: string; parent_task_id?: string } = { id: newId };
    if (task.blockedBy && taskIdMap.has(task.blockedBy)) {
      updates.blocked_by = taskIdMap.get(task.blockedBy);
    }
    if (task.parent_task_id && taskIdMap.has(task.parent_task_id)) {
      updates.parent_task_id = taskIdMap.get(task.parent_task_id);
    }
    if (Object.keys(updates).length > 1) {
      await backend.canDoList.update(updates);
    }
  }

  // Calendars: no cross-references to remap.
  for (const calendar of data.data.calendars) {
    const result = await backend.calendars.create({
      name: calendar.name,
      color: calendar.color,
      is_visible: calendar.isVisible,
      is_default: calendar.isDefault,
      type: calendar.type as 'regular' | 'ics' | undefined,
      ics_url: calendar.icsUrl,
      last_sync: calendar.lastSync,
    });
    if (result.data) calendarIdMap.set(calendar.id, result.data.id);
  }

  // Calendar events: calendar_id and task_id can be remapped immediately (calendars and
  // tasks are already created); parent_group_event_id is wired up afterward since group
  // events may reference each other within this same batch.
  for (const event of data.data.calendarEvents) {
    // Older exports may hold only the readable pattern; the rule itself is complete.
    const recurrence_rule = event.recurrence_rule ?? (event.recurrencePattern
      ? JSON.stringify({
          frequency: event.recurrencePattern.frequency,
          interval: event.recurrencePattern.interval,
          end_date: event.recurrencePattern.endDate,
          days_of_week: event.recurrencePattern.daysOfWeek,
        })
      : undefined);

    const result = await backend.calendarEvents.create({
      title: event.title,
      description: event.description,
      location: event.location,
      start_time: event.startTime,
      end_time: event.endTime,
      all_day: event.isAllDay,
      calendar_id: (event.calendarId && calendarIdMap.get(event.calendarId)) || event.calendarId || '',
      recurrence_rule,
      recurrence_exception: event.recurrence_exception,
      import_uid: event.import_uid,
      reminder: event.reminder,
      is_group_event: event.is_group_event,
      is_task_reservation_space: event.is_task_reservation_space,
      task_id: event.task_id ? taskIdMap.get(event.task_id) : undefined,
    });
    if (result.data) eventIdMap.set(event.id, result.data.id);
  }
  for (const event of data.data.calendarEvents) {
    const newId = eventIdMap.get(event.id);
    if (!newId) continue;
    const updates: { id: string; parent_group_event_id?: string } = { id: newId };
    if (event.parent_group_event_id && eventIdMap.has(event.parent_group_event_id)) {
      updates.parent_group_event_id = eventIdMap.get(event.parent_group_event_id);
    }
    if (Object.keys(updates).length > 1) {
      await backend.calendarEvents.update(updates);
    }
  }

  // Countdowns: event_id remapped to the freshly created calendar event.
  for (const countdown of data.data.countdowns || []) {
    const eventId = eventIdMap.get(countdown.event_id) || countdown.event_id;
    await backend.countdowns.create({
      event_id: eventId,
      target: countdown.target,
      task_id: countdown.task_id ? taskIdMap.get(countdown.task_id) : undefined,
    });
  }

  // User settings: singleton, no id to remap.
  if (data.data.userSettings) {
    await backend.userSettings.update(data.data.userSettings);
  }
}

// Change user password
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const backend = getBackend();
  const { error } = await backend.auth.updatePassword({ currentPassword, password: newPassword });
  if (error) {
    throw new Error(error);
  }
}

/** Deletes the account with all its data and signs out. */
export async function deleteAccount(): Promise<void> {
  const backend = getBackend();
  if (!backend.auth.deleteAccount) {
    throw new Error('Deleting the account is not supported by this backend');
  }
  const { error } = await backend.auth.deleteAccount();
  if (error) {
    throw new Error(error);
  }
}
