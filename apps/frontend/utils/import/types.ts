import type { IcsEvent, IcsIssueKind, IcsTodo } from '@/utils/calendar/ics-parser';

export type ImportIssueKind =
  | IcsIssueKind
  /** A date text nobody can place: it goes into the description. */
  | 'dateUnreadable'
  /** A note, which becomes a to-do. */
  | 'note';

export interface ImportIssue {
  kind: ImportIssueKind;
  title: string;
}

export interface ImportedTodo extends IcsTodo {
  /** Part of the list it was in; becomes a project inside the list's project. */
  section?: string;
  durationMinutes?: number;
  /** First day it was meant to be done, "YYYY-MM-DD". */
  notBefore?: string;
}

/** One calendar or to-do list from a file, whatever app it comes from. */
export interface ImportSource {
  name: string;
  /** Group of lists it was in; becomes a project around the list's project. */
  folder?: string;
  description?: string;
  events: IcsEvent[];
  todos: ImportedTodo[];
  issues: ImportIssue[];
}
