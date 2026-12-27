/**
 * Takes calendar files over into Plandera. Every entry keeps the id it had in
 * the other calendar (`import_uid`, encrypted like the rest), so importing a
 * file again, or going on after an interruption, only adds what is missing.
 */
import type { DecryptedBackendInterface } from '@/utils/api/decrypted-backend-interface';
import type { CalendarDecrypted } from '@/utils/api/types';
import type { IcsEvent, IcsIssue, IcsTodo } from '@/utils/calendar/ics-parser';
import type { CalendarFile } from './import-files';

/** Requests at the same time. */
const PARALLEL = 5;
const COLORS = ['#4f46e5', '#22c55e', '#ef4444', '#eab308', '#06b6d4', '#a855f7'];

/** What one file would add. */
export interface PlannedCalendar {
  name: string;
  events: IcsEvent[];
  openTodos: IcsTodo[];
  completedTodos: IcsTodo[];
  /** Entries that are in Plandera already. */
  known: number;
  /** The calendar that earlier imported events of this file are in. */
  knownCalendarId?: string;
  /** The same for the project of its to-dos. */
  knownProjectId?: string;
  issues: IcsIssue[];
}

export interface ImportPlan {
  calendars: PlannedCalendar[];
  /** Task ids of earlier imported to-dos, for new sub-tasks of them. */
  taskIds: Map<string, string>;
}

export interface ImportChoice {
  planned: PlannedCalendar;
  /** An existing calendar, or undefined for a new one. */
  calendarId?: string;
}

/** The records an import made: enough to take it back. */
export interface ImportRecord {
  at: string;
  /** It stopped on the way: the next import goes on with this record. */
  incomplete?: boolean;
  calendars: string[];
  projects: string[];
  events: string[];
  tasks: string[];
}

export async function planImport(files: CalendarFile[], backend: DecryptedBackendInterface): Promise<ImportPlan> {
  const [events, tasks, calendars, projects] = await Promise.all([
    backend.calendarEvents.getAll(),
    backend.canDoList.getAll(),
    backend.calendars.getAll(),
    backend.projects.getAll({ all: true }),
  ]);
  const existingProjects = new Set(projects.data.map(({ id }) => id));
  const existingCalendars = new Set(calendars.data.map(({ id }) => id));
  const eventCalendars = new Map(events.data.flatMap((event) => (event.import_uid ? [[event.import_uid, event.calendar_id]] : [])));
  const taskIds = new Map(tasks.data.flatMap((task) => (task.import_uid ? [[task.import_uid, task.id]] : [])));
  const taskProjects = new Map(tasks.data.flatMap((task) => (task.import_uid ? [[task.import_uid, task.project_id]] : [])));
  const seenEvents = new Set(eventCalendars.keys());
  const seenTasks = new Set(taskIds.keys());
  const isNew = (seen: Set<string>) => ({ uid }: { uid: string }) => !seen.has(uid) && !!seen.add(uid);

  return {
    taskIds,
    calendars: files.map(({ name, calendar }) => {
      const knownCalendarId = calendar.events
        .map(({ uid }) => eventCalendars.get(uid))
        .find((id) => id !== undefined && existingCalendars.has(id));
      const newEvents = calendar.events.filter(isNew(seenEvents));
      const newTodos = calendar.todos.filter(isNew(seenTasks));
      return {
        name: calendar.name ?? name,
        events: newEvents,
        openTodos: newTodos.filter(({ completed }) => !completed),
        completedTodos: newTodos.filter(({ completed }) => completed),
        known: calendar.events.length + calendar.todos.length - newEvents.length - newTodos.length,
        knownCalendarId,
        knownProjectId: calendar.todos
          .map(({ uid }) => taskProjects.get(uid))
          .find((id) => id !== undefined && existingProjects.has(id)),
        issues: calendar.issues,
      };
    }),
  };
}

/** Runs `work` on all items, a few at a time. After a failure no new ones start. */
async function eachParallel<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  let failed = false;
  const results = await Promise.allSettled(
    Array.from({ length: PARALLEL }, async () => {
      for (const item of queue) {
        if (failed) {
          return;
        }
        try {
          await work(item);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) {
    throw failure.reason;
  }
}

function created<T extends { id: string }>(response: { data: T | null; error?: string | null }): string {
  if (!response.data) {
    throw new Error(response.error ?? 'The server did not store the entry');
  }
  return response.data.id;
}

/** To-dos in rounds, each one after its parent; a parent outside the import does not hold anything up. */
function* parentsFirst(todos: IcsTodo[]): Generator<IcsTodo[]> {
  let waiting = todos;
  while (waiting.length > 0) {
    const uids = new Set(waiting.map(({ uid }) => uid));
    const ready = waiting.filter(({ parentUid }) => !parentUid || !uids.has(parentUid));
    // To-dos that name each other as parents: take them as they are.
    const round = ready.length > 0 ? ready : waiting;
    yield round;
    waiting = waiting.filter((todo) => !round.includes(todo));
  }
}

export interface ImportOptions {
  /** Title for entries that have none. */
  untitled: string;
  includeCompleted: boolean;
  onProgress?: (done: number) => void;
}

/** Adds the chosen calendars. `record` fills up on the way, so it is right after a failure too. */
export async function runImport(
  plan: ImportPlan,
  choices: ImportChoice[],
  backend: DecryptedBackendInterface,
  record: ImportRecord,
  { untitled, includeCompleted, onProgress }: ImportOptions,
): Promise<void> {
  const taskIds = new Map(plan.taskIds);
  let done = 0;
  const step = () => onProgress?.((done += 1));

  for (const [index, { planned, calendarId }] of choices.entries()) {
    if (planned.events.length > 0) {
      let target = calendarId;
      if (!target) {
        target = created(
          await backend.calendars.create({
            name: planned.name,
            color: COLORS[index % COLORS.length],
            is_visible: true,
            is_default: false,
            type: 'regular',
          }),
        );
        record.calendars.push(target);
      }
      const targetId = target;
      await eachParallel(planned.events, async (event) => {
        const id = created(
          await backend.calendarEvents.create({
            title: event.title || untitled,
            description: event.description,
            location: event.location,
            start_time: event.start.toISOString(),
            end_time: event.end.toISOString(),
            all_day: event.allDay,
            calendar_id: targetId,
            recurrence_rule: event.recurrenceRule,
            recurrence_exception: event.recurrenceException,
            import_uid: event.uid,
          }),
        );
        record.events.push(id);
        step();
      });
    }

    const todos = [...planned.openTodos, ...(includeCompleted ? planned.completedTodos : [])];
    if (todos.length > 0) {
      let project = planned.knownProjectId;
      if (!project) {
        project = created(await backend.projects.create({ name: planned.name, color: COLORS[index % COLORS.length] }));
        record.projects.push(project);
      }
      const projectId = project;
      for (const round of parentsFirst(todos)) {
        await eachParallel(round, async (todo) => {
          const id = created(
            await backend.canDoList.create({
              content: todo.title,
              description: todo.description,
              completed: todo.completed,
              due_date: todo.due?.toISOString(),
              impact: todo.impact,
              tags: todo.tags,
              project_id: projectId,
              parent_task_id: todo.parentUid && taskIds.get(todo.parentUid),
              import_uid: todo.uid,
            }),
          );
          taskIds.set(todo.uid, id);
          record.tasks.push(id);
          step();
        });
      }
    }
  }
}

/**
 * Takes an import back. New calendars and projects stay if something else was
 * put into them since. Returns how many entries could not be deleted.
 */
export async function undoImport(record: ImportRecord, backend: DecryptedBackendInterface): Promise<number> {
  const [events, tasks, calendars, projects] = await Promise.all([
    backend.calendarEvents.getAll(),
    backend.canDoList.getAll(),
    backend.calendars.getAll(),
    backend.projects.getAll({ all: true }),
  ]);
  let failed = 0;
  /** Deletes those that still exist and returns the ones that are left. */
  const remove = async (ids: string[], existing: { id: string }[], del: (id: string) => Promise<{ error: string | null }>) => {
    const present = new Set(existing.map(({ id }) => id));
    const left = new Set(present);
    await eachParallel(ids.filter((id) => present.has(id)), async (id) => {
      const { error } = await del(id);
      if (error) {
        failed += 1;
      } else {
        left.delete(id);
      }
    });
    return left;
  };

  const eventsLeft = await remove(record.events, events.data, (id) => backend.calendarEvents.delete(id));
  const tasksLeft = await remove(record.tasks, tasks.data, (id) => backend.canDoList.delete(id));
  const usedCalendars = new Set(events.data.filter(({ id }) => eventsLeft.has(id)).map((event) => event.calendar_id));
  const usedProjects = new Set([
    ...tasks.data.filter(({ id }) => tasksLeft.has(id)).map((task) => task.project_id),
    ...projects.data.map((project) => project.parent_id),
  ]);
  await remove(record.calendars.filter((id) => !usedCalendars.has(id)), calendars.data, (id) => backend.calendars.delete(id));
  await remove(record.projects.filter((id) => !usedProjects.has(id)), projects.data, (id) => backend.projects.delete(id));
  return failed;
}

/** Calendars events can be put into (not those shown from an address). */
export const isWritableCalendar = (calendar: CalendarDecrypted) => calendar.type !== 'ics';

/** The record for a new import; one that continues a stopped import can be undone together with it. */
export function startRecord(last: ImportRecord | null): ImportRecord {
  const base = last?.incomplete ? last : null;
  return {
    at: new Date().toISOString(),
    calendars: [...(base?.calendars ?? [])],
    projects: [...(base?.projects ?? [])],
    events: [...(base?.events ?? [])],
    tasks: [...(base?.tasks ?? [])],
  };
}

/** The last import is remembered on this device (record ids only), so it can be undone later. */
const storageKey = (userId: string) => `plandera-last-import:${userId}`;

export function loadLastImport(userId: string): ImportRecord | null {
  try {
    return JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null');
  } catch {
    return null;
  }
}

export function saveLastImport(userId: string, record: ImportRecord | null): void {
  try {
    if (record) {
      localStorage.setItem(storageKey(userId), JSON.stringify(record));
    } else {
      localStorage.removeItem(storageKey(userId));
    }
  } catch {
    // Storage full or blocked: undo then only works until the page is left.
  }
}
