/**
 * Reads the Tasks.json of Google Takeout: all lists of Google Tasks in one file.
 * Google does not document it; the fields are those of its Tasks API.
 */
import { wallTimeToLocal } from '@/utils/calendar/time-zones';
import type { ImportedTodo, ImportSource } from './types';

interface GoogleTask {
  id?: string;
  title?: string;
  notes?: string;
  status?: string;
  due?: string;
  parent?: string;
  deleted?: boolean;
  links?: { description?: string; link?: string }[];
}

interface GoogleTaskLists {
  kind?: string;
  items?: { id?: string; title?: string; items?: GoogleTask[] }[];
}

/**
 * Whole days are midnight, either in the user's own time zone or in UTC.
 * The second kind would be another day west of Greenwich.
 */
function readDue(due: string | undefined): Date | undefined {
  const instant = Date.parse(due ?? '');
  if (Number.isNaN(instant)) {
    return undefined;
  }
  return /T00:00:00(?:\.0+)?Z$/.test(due!) ? wallTimeToLocal(instant) : new Date(instant);
}

/** One source for each list; null if the text is no Google Tasks export. */
export function readGoogleTasks(text: string): ImportSource[] | null {
  let file: GoogleTaskLists | null;
  try {
    file = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return null;
  }
  if (file?.kind !== 'tasks#taskLists') {
    return null;
  }
  return (file.items ?? []).map((list) => ({
    name: list.title || 'Google Tasks',
    events: [],
    issues: [],
    todos: (list.items ?? [])
      .filter(({ deleted, title, notes }) => !deleted && (title?.trim() || notes?.trim()))
      .map((task, index): ImportedTodo => {
        const title = task.title?.trim() || task.notes!.trim().split('\n')[0];
        const links = (task.links ?? []).map(({ description, link }) => [description, link].filter(Boolean).join(' '));
        return {
          uid: `google-tasks:${task.id ?? `${list.id ?? list.title}/${title}/${index}`}`,
          parentUid: task.parent ? `google-tasks:${task.parent}` : undefined,
          title,
          description: [task.title?.trim() ? task.notes?.trim() : '', ...links].filter(Boolean).join('\n\n') || undefined,
          due: readDue(task.due),
          completed: task.status === 'completed',
        };
      }),
  }));
}
