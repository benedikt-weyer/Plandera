import { format } from 'date-fns';
import { create } from 'zustand';

import { SchedulerCalendarService } from '@/app/scheduler-calendar-service';
import { SchedulerICSService } from '@/app/scheduler-ics-service';
import { CalendarEventsService } from '@/services/calendar-events/calendar-events-service';
import { CalendarService } from '@/services/calendar/calendar-service';
import { TaskService } from '@/services/tasks/task-service';
import { useSettingsStore } from '@/stores/settings-store';
import type { BackendInterface } from '@/utils/api/backend-interface';
import { getDecryptedBackend } from '@/utils/api/decrypted-backend';
import { DecryptedBackendImpl } from '@/utils/api/decrypted-backend-impl';
import type {
  CanDoItemDecrypted,
  CreateCanDoItemDecryptedRequest,
  ProjectDecrypted,
  RealtimeMessage,
  TaskChanges,
} from '@/utils/api/types';
import type { Calendar, CalendarEvent, RecurrenceFrequency } from '@/utils/calendar/calendar-types';
import { getRecurrencePattern } from '@/utils/calendar/eventDataProcessing';
import { getBaseEventId } from '@/utils/calendar/event-groups';
import { serializeRecurrencePattern } from '@/utils/calendar/recurrence';
import { getStoredCryptKey } from '@/utils/cryptography/encryption';
import type { ReminderChoice } from '@/utils/reminders/reminders';

import { currentTexts } from '../i18n/language';
import { backend, reconnectRealtime, recordStore } from '../platform/backend';
import { recordCache } from '../platform/record-cache';

interface Data {
  /** False until the local copy was read for the first time. */
  loaded: boolean;
  refreshing: boolean;
  /** While entries are decrypted for the first time, which takes a phone some 10 ms each. */
  progress: { done: number; total: number } | null;
  tasks: CanDoItemDecrypted[];
  projects: ProjectDecrypted[];
  calendars: Calendar[];
  events: CalendarEvent[];
  /** Of subscribed calendars: read from their address, never stored. */
  subscribedEvents: CalendarEvent[];
}

const EMPTY: Data = {
  loaded: false,
  refreshing: false,
  progress: null,
  tasks: [],
  projects: [],
  calendars: [],
  events: [],
  subscribedEvents: [],
};

export const useData = create<Data>(() => EMPTY);
const { setState, getState } = useData;

const byOrder = (a: { display_order: number; created_at: string }, b: { display_order: number; created_at: string }) =>
  a.display_order - b.display_order || a.created_at.localeCompare(b.created_at);

// --- loading ---------------------------------------------------------------

let session = 0;

type StoredRecord = Awaited<ReturnType<typeof recordStore.list>>[number]['data'] & { created_at?: string };
type Collection = 'can_do_list' | 'projects' | 'calendars' | 'calendar_events';

const BATCH = 40;

/** Shows what is stored on the phone. Everything comes from there; the server only fills it (see refresh). */
async function readLocalCopy(): Promise<void> {
  const cryptKey = getStoredCryptKey();
  if (!cryptKey) return;
  const current = session;

  const stored = async (collection: Collection) =>
    (await recordStore.list(collection))
      .map((record) => record.data as StoredRecord)
      // The newest first: most likely what someone wants to see
      .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const calendars = await stored('calendars');
  const projects = await stored('projects');
  const tasks = await stored('can_do_list');
  const events = await stored('calendar_events');
  const total = tasks.length + events.length;
  let done = 0;

  /** Decrypts in batches. The first time, each batch shows as soon as it is ready. */
  const read = async <T>(records: StoredRecord[], pick: (local: DecryptedBackendImpl) => Promise<{ data: T[] }>, show: (items: T[]) => void) => {
    const items: T[] = [];
    for (let start = 0; start < records.length; start += BATCH) {
      const batch = async () => ({ data: records.slice(start, start + BATCH), error: null });
      const local = new DecryptedBackendImpl(
        { canDoList: { getAll: batch }, projects: { getAll: batch }, calendars: { getAll: batch }, calendarEvents: { getAll: batch } } as unknown as BackendInterface,
        cryptKey,
        null, // Only needed for encrypting
      );
      items.push(...(await pick(local)).data);
      if (current !== session) return items;
      if (!getState().loaded) {
        if (records === tasks || records === events) done += Math.min(BATCH, records.length - start);
        setState({ progress: { done, total } });
        show([...items]);
      }
    }
    if (current === session) show(items);
    return items;
  };

  await read(calendars, (local) => local.calendars.getAll(), (items) => setState({ calendars: items.reverse() }));
  await read(projects, (local) => local.projects.getAll(), (items) => setState({ projects: items.sort((a, b) => a.order - b.order) }));
  await read(events, (local) => local.calendarEvents.getAll(), (items) => setState({ events: items }));
  await read(tasks, (local) => local.canDoList.getAll(), (items) => setState({ tasks: items.sort(byOrder) }));
}

/** Sends waiting changes, fetches everything new, and shows it. */
export async function refresh(): Promise<void> {
  const current = session;
  setState({ refreshing: true });
  try {
    await backend.sync().catch((error) => console.warn('[data] Could not sync', error));
    if (current !== session) return;
    await readLocalCopy();
    if (current !== session) return;
    setState({ loaded: true, progress: null });
    recordCache.dropUnused();
    if (backend.getStatus().isOnline) {
      await useSettingsStore.getState().loadSettings();
      if (!getState().calendars.some((calendar) => calendar.type !== 'ics' && calendar.is_default)) {
        await new SchedulerCalendarService(getDecryptedBackend()).ensureDefaultCalendar();
        await readLocalCopy();
      }
      const subscribed = await new SchedulerICSService(getDecryptedBackend()).fetchAllICSEvents(getState().calendars);
      if (current === session) setState({ subscribedEvents: subscribed });
    }
  } finally {
    if (current === session) setState({ refreshing: false });
  }
}

function applyRealtime<T extends { id: string }>(items: T[], { eventType, new: changed, old }: RealtimeMessage<T>): T[] {
  if (eventType === 'DELETE') return old ? items.filter((item) => item.id !== old.id) : items;
  if (!changed) return items;
  return items.some((item) => item.id === changed.id)
    ? items.map((item) => (item.id === changed.id ? changed : item))
    : [...items, changed];
}

let stopListening: (() => void) | null = null;

function listen(): void {
  stopListening?.();
  const decrypted = getDecryptedBackend();
  const subscriptions = [
    decrypted.canDoList.subscribe((message) => setState({ tasks: applyRealtime(getState().tasks, message).sort(byOrder) })),
    decrypted.projects.subscribe((message) => setState({ projects: applyRealtime(getState().projects, message) })),
    decrypted.calendars.subscribe((message) => setState({ calendars: applyRealtime(getState().calendars, message) })),
    decrypted.calendarEvents.subscribe((message) => setState({ events: applyRealtime(getState().events, message) })),
  ];
  // After being offline, a sync may have changed anything.
  let seen = backend.getStatus().syncVersion;
  const unsubscribeStatus = backend.subscribeStatus(() => {
    const { syncVersion } = backend.getStatus();
    if (syncVersion === seen) return;
    seen = syncVersion;
    if (!getState().refreshing) void readLocalCopy();
  });
  stopListening = () => {
    subscriptions.forEach((subscription) => subscription.unsubscribe());
    unsubscribeStatus();
    stopListening = null;
  };
}

/** Call once signed in: shows the local copy at once, then what the server has. */
export async function openData(): Promise<void> {
  listen();
  const current = session;
  await readLocalCopy().catch((error) => console.warn('[data] Could not read the local copy', error));
  // Without a calendar this is a new phone, and what matters is still to come
  if (current === session && getState().calendars.length > 0) setState({ loaded: true, progress: null });
  await refresh();
}

/** The app comes back to the front: the connection may be gone, and other devices may have changed things. */
export function resumeData(): void {
  if (!stopListening) return;
  reconnectRealtime();
  if (!getState().refreshing) void refresh();
}

/** The password changed, and with it the key. */
export function reopenData(): void {
  if (stopListening) listen();
}

export function closeData(): void {
  session += 1;
  stopListening?.();
  recordCache.clear();
  setState(EMPTY, true);
}

// --- to-dos ----------------------------------------------------------------

const tasksService = () => new TaskService(getDecryptedBackend());
const putTask = (task: CanDoItemDecrypted) =>
  setState(({ tasks }) => ({ tasks: [...tasks.filter(({ id }) => id !== task.id), task].sort(byOrder) }));

export async function addTask(values: CreateCanDoItemDecryptedRequest): Promise<CanDoItemDecrypted> {
  const last = Math.max(-1, ...getState().tasks.map((task) => task.display_order));
  const task = await tasksService().createTask({ ...values, display_order: values.display_order ?? last + 1 });
  putTask(task);
  return task;
}

export async function changeTask(id: string, changes: TaskChanges): Promise<void> {
  putTask(await tasksService().updateTask({ id, ...changes }));
}

export function subtasksOf(id: string, tasks: CanDoItemDecrypted[]): CanDoItemDecrypted[] {
  return tasks.filter((task) => task.parent_task_id === id).flatMap((task) => [task, ...subtasksOf(task.id, tasks)]);
}

/** Completing a to-do completes its sub-tasks too, as in the web app. Shown at once, undone if it fails. */
export async function completeTask(id: string, completed: boolean): Promise<void> {
  const before = getState().tasks;
  const ids = [id, ...(completed ? subtasksOf(id, before).filter((task) => !task.completed).map((task) => task.id) : [])];
  setState({ tasks: before.map((task) => (ids.includes(task.id) ? { ...task, completed } : task)) });
  try {
    for (const taskId of ids) putTask(await tasksService().toggleTaskComplete(taskId, completed));
  } catch (error) {
    await readLocalCopy();
    throw error;
  }
}

export async function removeTask(id: string): Promise<void> {
  // The time planned for it in the calendar goes too, as in the web app
  const planned = getState().events.find((event) => event.task_id === id);
  if (planned) await removeEvent(planned, 'all');
  await tasksService().deleteTask(id);
  setState(({ tasks }) => ({ tasks: tasks.filter((task) => task.id !== id) }));
  await readLocalCopy(); // The server may have changed others that pointed at it
}

// --- events ----------------------------------------------------------------

export interface EventDraft {
  title: string;
  description: string;
  location: string;
  calendarId: string;
  start: Date;
  end: Date;
  isAllDay: boolean;
  frequency: RecurrenceFrequency;
  interval: number;
  /** "yyyy-MM-dd", the last day it can happen on. */
  repeatUntil: string | null;
  /** Null: as in the settings. */
  reminder: ReminderChoice | null;
}

/** Which dates of a series a change is for. */
export type SeriesScope = 'this' | 'future' | 'all';

const eventsService = () => new CalendarEventsService(getDecryptedBackend());

export const storedEvent = (id: string) => getState().events.find((event) => event.id === getBaseEventId(id));
export const isSeries = (event: CalendarEvent) => {
  const stored = storedEvent(event.id) ?? event;
  return getRecurrencePattern(stored) !== undefined;
};

/** Whole days are stored from the first second to the last, in local time. */
const spanOf = ({ start, end, isAllDay }: EventDraft) =>
  isAllDay
    ? {
        start: new Date(`${format(start, 'yyyy-MM-dd')}T00:00:00`),
        end: new Date(`${format(end, 'yyyy-MM-dd')}T23:59:59`),
      }
    : { start, end };

function ruleOf({ frequency, interval, repeatUntil }: EventDraft): string | undefined {
  if (frequency === 'none') return undefined;
  return serializeRecurrencePattern({
    frequency,
    interval,
    endDate: repeatUntil ? new Date(`${repeatUntil}T23:59:59.999`) : undefined,
  });
}

export async function addEvent(draft: EventDraft): Promise<void> {
  const span = spanOf(draft);
  const event = await eventsService().createCalendarEvent({
    title: draft.title,
    description: draft.description,
    location: draft.location,
    calendarId: draft.calendarId,
    startTime: span.start,
    endTime: span.end,
    isAllDay: draft.isAllDay,
    recurrenceRule: ruleOf(draft),
    reminder: draft.reminder,
  });
  setState(({ events }) => ({ events: [...events, event] }));
}

type SeriesResult = { success: boolean; updatedEvents?: CalendarEvent[]; error?: string };

function applySeriesResult(result: SeriesResult): void {
  if (!result.success) throw new Error(result.error ?? currentTexts().t('mobile.saveFailed'));
  if (result.updatedEvents) setState({ events: result.updatedEvents });
}

export async function changeEvent(event: CalendarEvent, draft: EventDraft, scope: SeriesScope): Promise<void> {
  const span = spanOf(draft);
  if (!isSeries(event)) {
    const changed = await eventsService().updateCalendarEvent(getBaseEventId(event.id), {
      title: draft.title,
      description: draft.description,
      location: draft.location,
      calendarId: draft.calendarId,
      startTime: span.start,
      endTime: span.end,
      isAllDay: draft.isAllDay,
      recurrenceRule: ruleOf(draft),
      reminder: draft.reminder,
    });
    setState(({ events }) => ({ events: events.map((item) => (item.id === changed.id ? changed : item)) }));
    return;
  }

  const changes = {
    title: draft.title,
    description: draft.description,
    location: draft.location,
    calendarId: draft.calendarId,
    startDate: format(span.start, 'yyyy-MM-dd'),
    startTime: format(span.start, 'HH:mm:ss'),
    endDate: format(span.end, 'yyyy-MM-dd'),
    endTime: format(span.end, 'HH:mm:ss'),
    isAllDay: draft.isAllDay,
    reminder: draft.reminder,
    ...(scope !== 'this' && {
      recurrenceFrequency: draft.frequency,
      recurrenceInterval: draft.interval,
      recurrenceEndDate: draft.repeatUntil ?? '',
    }),
  };
  const service = eventsService();
  const { events } = getState();
  if (scope === 'this') applySeriesResult(await service.modifyThisOccurrence(event, changes, events));
  else if (scope === 'future') applySeriesResult(await service.modifyThisAndFuture(event, changes, events));
  else applySeriesResult(await service.modifyAllInSeries(event, changes, events));
}

export async function removeEvent(event: CalendarEvent, scope: SeriesScope): Promise<void> {
  const service = eventsService();
  const { events } = getState();
  if (isSeries(event) && scope === 'this') {
    applySeriesResult(await service.deleteThisOccurrence(event, events));
  } else if (isSeries(event) && scope === 'future') {
    applySeriesResult(await service.deleteThisAndFuture(event, events));
  } else {
    const id = getBaseEventId(event.id);
    await service.deleteCalendarEvent(id);
    setState({ events: events.filter((item) => item.id !== id) });
    await readLocalCopy();
  }
}

export async function showCalendar(id: string, isVisible: boolean): Promise<void> {
  const calendar = await new CalendarService(getDecryptedBackend()).toggleCalendarVisibility(id, isVisible);
  setState(({ calendars }) => ({ calendars: calendars.map((item) => (item.id === id ? calendar : item)) }));
}

/** The events of the calendars that are switched on. */
export function visibleEvents({ calendars, events, subscribedEvents }: Data): CalendarEvent[] {
  const hidden = new Set(calendars.filter((calendar) => !calendar.is_visible).map((calendar) => calendar.id));
  return [...events, ...subscribedEvents].filter((event) => !hidden.has(event.calendar_id));
}
