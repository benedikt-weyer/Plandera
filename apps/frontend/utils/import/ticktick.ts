/** Reads the CSV backup of TickTick: all lists in one table, below a few lines about the backup. */
import { wallTimeIn, wallTimeToLocal } from '@/utils/calendar/time-zones';
import { readCsvTable, type CsvRecord } from './csv';
import type { ImportedTodo, ImportSource } from './types';

/** TickTick's own numbers, and the names some exports use instead. */
const IMPACT: Record<string, number> = { '5': 9, '3': 6, '1': 3, p1: 9, p2: 6, p3: 3 };
const DAY_MS = 24 * 60 * 60_000;
/** Column of to-dos that are in no section. */
const NO_SECTION = 'Not Sectioned';

/** "2026-12-26T23:00:00+0000" */
function parseInstant(value: string): number | null {
  const match = value.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|([+-]\d{2}):?(\d{2}))?$/);
  if (!match) {
    return null;
  }
  const instant = Date.parse(`${match[1]}T${match[2]}${match[3] ? `${match[3]}:${match[4]}` : 'Z'}`);
  return Number.isNaN(instant) ? null : instant;
}

/** Checklist items stand in the text, each behind a small open or filled square. */
function splitChecklist(content: string): { text: string; items: { title: string; completed: boolean }[] } {
  const [text, ...parts] = content.split(/(?=[▫▪])/);
  const startsWithItem = /^[▫▪]/.test(text);
  return {
    text: startsWithItem ? '' : text.trim(),
    items: (startsWithItem ? [text, ...parts] : parts)
      .map((part) => ({ title: part.slice(1).trim(), completed: part.startsWith('▪') }))
      .filter(({ title }) => title !== ''),
  };
}

function readTimes(row: CsvRecord): { due?: Date; durationMinutes?: number } {
  const start = parseInstant(row('Start Date'));
  const end = parseInstant(row('Due Date')) ?? start;
  if (end === null) {
    return {};
  }
  const allDay = row('Is All Day').toLowerCase() === 'true';
  if (allDay || row('Is Floating').toLowerCase() === 'true') {
    // Midnight in the to-do's own zone, so the day there is the day meant.
    const wall = wallTimeIn(row('Timezone'), end);
    const local = wall === null ? new Date(end) : wallTimeToLocal(wall);
    if (allDay) {
      local.setHours(0, 0, 0, 0);
    }
    return { due: local };
  }
  const length = start === null ? 0 : end - start;
  return { due: new Date(end), durationMinutes: length > 0 && length < DAY_MS ? Math.round(length / 60_000) : undefined };
}

/** One source for each list; null if the text is no TickTick backup. */
export function readTickTick(text: string): ImportSource[] | null {
  const rows = readCsvTable(text, ['List Name', 'Title', 'Status']);
  if (!rows) {
    return null;
  }

  const lists = new Map<string, ImportSource>();
  for (const row of rows) {
    const folder = row('Folder Name') || undefined;
    const name = row('List Name') || 'TickTick';
    const listKey = `${folder ?? ''}/${name}`;
    const list = lists.get(listKey) ?? { name, folder, events: [], todos: [], issues: [] };
    lists.set(listKey, list);

    const kind = row('Kind').toUpperCase();
    const isChecklist = kind === 'CHECKLIST' || row('Is Check list').toUpperCase() === 'Y';
    const content = row('Content').replace(/\r\n?/g, '\n');
    const { text: notes, items } = isChecklist ? splitChecklist(content) : { text: content, items: [] };
    // A to-do can consist of its text alone.
    const title = row('Title') || notes.split('\n')[0];
    if (!title && items.length === 0) {
      continue;
    }

    const id = row('taskId') || `${listKey}/${title}/${row('Created Time')}`;
    const parentId = row('parentId');
    const repeat = row('Repeat');
    if (repeat) {
      list.issues.push({ kind: 'todoRepeat', title });
    }
    if (kind === 'NOTE') {
      list.issues.push({ kind: 'note', title });
    }
    const tags = row('Tags').split(',').map((tag) => tag.trim().replace(/^#/, '')).filter(Boolean);
    const column = row('Column Name');
    const section = column && column !== NO_SECTION ? column : undefined;
    const status = row('Status');
    const todo: ImportedTodo = {
      uid: `ticktick:${id}`,
      parentUid: parentId && parentId !== '0' ? `ticktick:${parentId}` : undefined,
      section,
      title,
      description: [notes === title ? '' : notes, repeat && `↻ ${repeat.replace(/^RRULE:/, '')}`].filter(Boolean).join('\n\n') || undefined,
      // 0 is open; the others are done, archived or given up.
      completed: status !== '' && status !== '0',
      impact: IMPACT[row('Priority').toLowerCase()],
      tags: tags.length > 0 ? tags : undefined,
      ...readTimes(row),
    };
    list.todos.push(todo);

    const seen = new Map<string, number>();
    for (const item of items) {
      const count = (seen.get(item.title) ?? 0) + 1;
      seen.set(item.title, count);
      list.todos.push({
        uid: `${todo.uid}/${item.title}${count > 1 ? `#${count}` : ''}`,
        parentUid: todo.uid,
        section,
        title: item.title,
        completed: todo.completed || item.completed,
      });
    }
  }

  // One column for a whole list says nothing (the name of the default one depends on the language).
  for (const list of lists.values()) {
    if (new Set(list.todos.map(({ section }) => section)).size === 1) {
      list.todos.forEach((todo) => {
        todo.section = undefined;
      });
    }
  }
  return [...lists.values()];
}
