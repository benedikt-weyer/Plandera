/**
 * Reads the CSV files of Todoist: one project each, exported alone or as part
 * of a backup. Format: https://www.todoist.com/help/articles/YC8YvN
 */
import { namedZone, wallTimeToLocal } from '@/utils/calendar/time-zones';
import { readCsvTable, type CsvRecord } from './csv';
import { isRepeatingText, parseDateText, type TextDate } from './date-text';
import type { ImportedTodo, ImportIssue, ImportSource } from './types';

const IMPACT: Record<string, number> = { '1': 9, '2': 6, '3': 3 };
const DAY_MINUTES = 24 * 60;

/** Backups name their files "Project [2203306141].csv". */
export const todoistProjectName = (fileName: string) => fileName.replace(/\s*\[[\w-]+\]$/, '') || fileName;

/** "Buy milk @shop @home": labels stand after the name. */
function splitLabels(content: string): { title: string; tags: string[] } {
  const labels = content.match(/(?:\s+@[^\s@]+)+$/)?.[0] ?? '';
  return {
    // "* " marks a to-do without a check box.
    title: content.slice(0, content.length - labels.length).replace(/^\*\s+/, '').trim(),
    tags: labels.split(/\s+/).filter(Boolean).map((label) => label.slice(1)),
  };
}

/** A comment's attachment is JSON; keep its name and address. */
const readComment = (content: string) =>
  content
    .replace(/\[\[file (\{[^]*?\})\]\]/g, (whole, json: string) => {
      try {
        const file = JSON.parse(json) as { file_name?: string; file_url?: string };
        return [file.file_name, file.file_url].filter(Boolean).join(' ') || whole;
      } catch {
        return whole;
      }
    })
    .trim();

function toDate({ wallTime, hasTime }: TextDate, timeZone: string): Date {
  const zone = hasTime && timeZone ? namedZone(timeZone) : null;
  return zone ? new Date(wallTime - zone(wallTime) * 60_000) : wallTimeToLocal(wallTime);
}

function durationOf(row: CsvRecord): number | undefined {
  const amount = Number(row('DURATION'));
  if (!(amount > 0)) {
    return undefined;
  }
  return row('DURATION_UNIT').toLowerCase() === 'day' ? amount * DAY_MINUTES : amount;
}

/**
 * Null if the text is no Todoist file. The files hold no ids, so a to-do is
 * known by where it is and what it says; `key` names the project in that.
 */
export function readTodoist(text: string, name: string, key: string, today = new Date()): ImportSource | null {
  const rows = readCsvTable(text, ['TYPE', 'CONTENT', 'INDENT']);
  if (!rows) {
    return null;
  }

  const todos: ImportedTodo[] = [];
  const issues: ImportIssue[] = [];
  const comments: string[] = [];
  const seen = new Map<string, number>();
  let section: string | undefined;
  /** The to-dos above the current row, one for each level. */
  let parents: ImportedTodo[] = [];

  for (const row of rows) {
    const type = row('TYPE').toLowerCase();
    const content = row('CONTENT');
    if (type === 'section') {
      section = content || undefined;
      parents = [];
    } else if (type === 'note') {
      const comment = readComment(content);
      const todo = parents.at(-1);
      if (todo) {
        todo.description = [todo.description, comment].filter(Boolean).join('\n\n');
      } else if (comment) {
        comments.push(comment);
      }
    } else if (type === 'task' && content) {
      const { title, tags } = splitLabels(content);
      const level = Math.max(1, Number(row('INDENT')) || 1);
      parents = parents.slice(0, level - 1);
      const parent = parents.at(-1);
      const path = `${parent?.uid ?? `todoist:${key}/${section ?? ''}`}/${title}`;
      const count = (seen.get(path) ?? 0) + 1;
      seen.set(path, count);

      const description = [row('DESCRIPTION')];
      const language = row('DATE_LANG');
      const dateText = row('DATE');
      const date = dateText ? parseDateText(dateText, language, today) : null;
      if (dateText && !date) {
        const repeats = isRepeatingText(dateText);
        issues.push({ kind: repeats ? 'todoRepeat' : 'dateUnreadable', title });
        description.push(repeats ? `↻ ${dateText}` : dateText);
      }
      const deadlineText = row('DEADLINE');
      const deadline = deadlineText ? parseDateText(deadlineText, row('DEADLINE_LANG') || language, today) : null;
      if (deadlineText && !deadline) {
        issues.push({ kind: 'dateUnreadable', title });
        description.push(deadlineText);
      }
      const due = deadline ?? date;

      const todo: ImportedTodo = {
        uid: count > 1 ? `${path}#${count}` : path,
        parentUid: parent?.uid,
        section,
        title,
        description: description.filter(Boolean).join('\n\n') || undefined,
        due: due ? toDate(due, row('TIMEZONE')) : undefined,
        // With a deadline, the other date is the day it was planned for.
        notBefore: deadline && date && date.wallTime <= deadline.wallTime ? new Date(date.wallTime).toISOString().slice(0, 10) : undefined,
        // Backups hold open to-dos only.
        completed: false,
        impact: IMPACT[row('PRIORITY')],
        durationMinutes: durationOf(row),
        tags: tags.length > 0 ? tags : undefined,
      };
      todos.push(todo);
      parents.push(todo);
    }
  }
  return { name, description: comments.join('\n\n') || undefined, events: [], todos, issues };
}
