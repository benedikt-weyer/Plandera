/**
 * Takes calendars and to-do lists of other apps over into Plandera. Every entry keeps the id it had in
 * the other app (`import_uid`, encrypted like the rest), so importing a
 * file again, or going on after an interruption, only adds what is missing.
 */
import type { DecryptedBackendInterface } from '@/utils/api/decrypted-backend-interface';
import type { CalendarDecrypted } from '@/utils/api/types';
import type { IcsEvent } from '@/utils/calendar/ics-parser';
import type { ImportedTodo, ImportIssue, ImportSource } from './types';

/** Requests at the same time. */
const PARALLEL = 5;
const COLORS = ['#4f46e5', '#22c55e', '#ef4444', '#eab308', '#06b6d4', '#a855f7'];

/** What one calendar or list would add. */
export interface PlannedSource {
  name: string;
  folder?: string;
  description?: string;
  /** It is a calendar, even if all its events are known. */
  isCalendar: boolean;
  events: IcsEvent[];
  openTodos: ImportedTodo[];
  completedTodos: ImportedTodo[];
  /** Entries that are in Plandera already. */
  known: number;
  /** The calendar that earlier imported events of it are in. */
  knownCalendarId?: string;
  /** The same for the project of its to-dos. */
  knownProjectId?: string;
  /** Projects of its sections, below that one. */
  knownSections: Map<string, string>;
  issues: ImportIssue[];
}

export interface ImportPlan {
  sources: PlannedSource[];
  /** Task ids of earlier imported to-dos, for new sub-tasks of them. */
  taskIds: Map<string, string>;
  /** Projects of folders from an earlier import. */
  folders: Map<string, string>;
}

export interface ImportChoice {
  planned: PlannedSource;
  /** An existing calendar for the events, or undefined for a new one. */
  calendarId?: string;
  /** An existing project for the to-dos, or undefined for a new one. */
  projectId?: string;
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

export async function planImport(sources: ImportSource[], backend: DecryptedBackendInterface): Promise<ImportPlan> {
  const [events, tasks, calendars, projects] = await Promise.all([
    backend.calendarEvents.getAll(),
    backend.canDoList.getAll(),
    backend.calendars.getAll(),
    backend.projects.getAll({ all: true }),
  ]);
  const parents = new Map(projects.data.map(({ id, parent_id }) => [id, parent_id]));
  const existingCalendars = new Set(calendars.data.map(({ id }) => id));
  const eventCalendars = new Map(events.data.flatMap((event) => (event.import_uid ? [[event.import_uid, event.calendar_id]] : [])));
  const taskIds = new Map(tasks.data.flatMap((task) => (task.import_uid ? [[task.import_uid, task.id]] : [])));
  const taskProjects = new Map(tasks.data.flatMap((task) => (task.import_uid ? [[task.import_uid, task.project_id]] : [])));
  const seenEvents = new Set(eventCalendars.keys());
  const seenTasks = new Set(taskIds.keys());
  const isNew = (seen: Set<string>) => ({ uid }: { uid: string }) => !seen.has(uid) && !!seen.add(uid);

  const folders = new Map<string, string>();
  const planned = sources.map((source): PlannedSource => {
    const { name, folder, description, events: allEvents, todos, issues } = source;
    const knownSections = new Map<string, string>();
    let knownProjectId: string | undefined;
    for (const { uid, section } of todos) {
      const project = taskProjects.get(uid);
      if (!project || !parents.has(project)) {
        continue;
      }
      if (section === undefined) {
        knownProjectId ??= project;
      } else if (!knownSections.has(section)) {
        knownSections.set(section, project);
      }
    }
    knownProjectId ??= [...knownSections.values()].map((id) => parents.get(id)).find(Boolean) ?? undefined;
    const folderId = knownProjectId && parents.get(knownProjectId);
    if (folder && folderId) {
      folders.set(folder, folderId);
    }

    const newEvents = allEvents.filter(isNew(seenEvents));
    const newTodos = todos.filter(isNew(seenTasks));
    return {
      name,
      folder,
      description,
      isCalendar: allEvents.length > 0,
      events: newEvents,
      openTodos: newTodos.filter(({ completed }) => !completed),
      completedTodos: newTodos.filter(({ completed }) => completed),
      known: allEvents.length + todos.length - newEvents.length - newTodos.length,
      knownCalendarId: allEvents
        .map(({ uid }) => eventCalendars.get(uid))
        .find((id) => id !== undefined && existingCalendars.has(id)),
      knownProjectId,
      knownSections,
      issues,
    };
  });
  return { sources: planned, taskIds, folders };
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
function* parentsFirst(todos: ImportedTodo[]): Generator<ImportedTodo[]> {
  let waiting = todos;
  while (waiting.length > 0) {
    const uids = new Set(waiting.map(({ uid }) => uid));
    const ready = waiting.filter(({ parentUid }) => !parentUid || !uids.has(parentUid));
    // To-dos that name each other as parents: take them as they are.
    const round = new Set(ready.length > 0 ? ready : waiting);
    yield [...round];
    waiting = waiting.filter((todo) => !round.has(todo));
  }
}

export interface ImportOptions {
  /** Title for entries that have none. */
  untitled: string;
  includeCompleted: boolean;
  onProgress?: (done: number) => void;
}

/** Adds the chosen calendars and lists. `record` fills up on the way, so it is right after a failure too. */
export async function runImport(
  plan: ImportPlan,
  choices: ImportChoice[],
  backend: DecryptedBackendInterface,
  record: ImportRecord,
  { untitled, includeCompleted, onProgress }: ImportOptions,
): Promise<void> {
  const taskIds = new Map(plan.taskIds);
  const folders = new Map(plan.folders);
  let done = 0;
  const step = () => onProgress?.((done += 1));
  const createProject = async (project: { name: string; description?: string; color: string; parent_id?: string }) => {
    const id = created(await backend.projects.create(project));
    record.projects.push(id);
    return id;
  };

  for (const [index, { planned, calendarId, projectId }] of choices.entries()) {
    const color = COLORS[index % COLORS.length];
    if (planned.events.length > 0) {
      let target = calendarId;
      if (!target) {
        target = created(
          await backend.calendars.create({
            name: planned.name,
            color,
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
      let folder = planned.folder && folders.get(planned.folder);
      if (planned.folder && !folder && !projectId) {
        folder = await createProject({ name: planned.folder, color });
        folders.set(planned.folder, folder);
      }
      const listProject = projectId
        ?? (await createProject({ name: planned.name, description: planned.description, color, parent_id: folder || undefined }));
      const sections = new Map(projectId && projectId === planned.knownProjectId ? planned.knownSections : []);
      for (const { section } of todos) {
        if (section !== undefined && !sections.has(section)) {
          sections.set(section, await createProject({ name: section, color, parent_id: listProject }));
        }
      }
      const order = new Map(todos.map((todo, position) => [todo, position]));
      for (const round of parentsFirst(todos)) {
        await eachParallel(round, async (todo) => {
          const id = created(
            await backend.canDoList.create({
              content: todo.title || untitled,
              description: todo.description,
              completed: todo.completed,
              due_date: todo.due?.toISOString(),
              impact: todo.impact,
              tags: todo.tags,
              duration_minutes: todo.durationMinutes,
              allowed_from_date: todo.notBefore,
              display_order: order.get(todo),
              project_id: todo.section === undefined ? listProject : sections.get(todo.section),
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
  await remove(record.calendars.filter((id) => !usedCalendars.has(id)), calendars.data, (id) => backend.calendars.delete(id));

  const usedProjects = new Set(tasks.data.filter(({ id }) => tasksLeft.has(id)).map((task) => task.project_id));
  let projectsLeft = projects.data;
  // Inner projects were made after the ones around them, so they go first.
  for (const id of [...record.projects].reverse()) {
    if (usedProjects.has(id) || projectsLeft.some((project) => project.parent_id === id)) {
      continue;
    }
    const left = await remove([id], projectsLeft, (project) => backend.projects.delete(project));
    projectsLeft = projectsLeft.filter((project) => left.has(project.id));
  }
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
