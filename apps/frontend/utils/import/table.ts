/** To-dos from any CSV file: the user says which column holds what. */
import { wallTimeToLocal } from '@/utils/calendar/time-zones';
import { parseCsv } from './csv';
import { isRepeatingText, parseDateText } from './date-text';
import type { ImportedTodo, ImportSource } from './types';

export const TABLE_FIELDS = ['title', 'notes', 'due', 'list', 'tags', 'priority', 'completed'] as const;
export type TableField = (typeof TABLE_FIELDS)[number];

export interface ImportTable {
  name: string;
  columns: string[];
  rows: string[][];
}

export interface TableChoice {
  /** Position of the column for each field that has one. */
  fields: Partial<Record<TableField, number>>;
  /** Whether 03/04 is the 4th of March. */
  monthFirst: boolean;
}

/** Column names in English, German and Spanish, best match first. */
const COLUMN_NAMES: Record<TableField, RegExp[]> = {
  title: [/^(?:title|task ?name|task|to-?do|titel|aufgabe|título|tarea)$/i, /^(?:name|subject|summary|content|betreff|nombre|asunto)$/i, /title|task|titel|aufgabe|tarea/i],
  notes: [/^(?:notes?|description|details|notizen?|beschreibung|notas?|descripción)$/i, /notes|description|beschreibung|descripción/i],
  due: [/^(?:due|due ?date|deadline|fällig|fälligkeit|fälligkeitsdatum|fällig am|vencimiento|fecha de vencimiento|fecha límite)$/i, /due|deadline|fällig|vencim/i, /^(?:date|datum|fecha)$/i],
  list: [/^(?:list|list ?name|project|projects|liste|projekt|lista|proyecto)$/i, /^(?:folder|section\/column|category|ordner|kategorie|carpeta|categoría)$/i],
  tags: [/^(?:tags?|labels?|schlagwörter|etiquetas?)$/i],
  priority: [/^(?:priority|priorität|prioridad)$/i],
  completed: [/^(?:completed|done|complete|is ?completed|erledigt|abgeschlossen|completada?|hecho)$/i, /^(?:status|state|estado)$/i, /^(?:completed (?:at|on|date)|completion date|erledigt am)$/i],
};
const DONE = /^(?:true|yes|y|x|1|✓|✔|☑|✅|done|completed?|closed|finished|ja|wahr|erledigt|abgeschlossen|fertig|sí|si|verdadero|hech[oa]|completad[oa]|terminad[oa])$/i;
const IMPACT: [RegExp, number][] = [
  [/^(?:p1|urgent|highest|critical|high|dringend|sehr hoch|hoch|urgente|alta)$/i, 9],
  [/^(?:p2|medium|normal|mittel|media)$/i, 6],
  [/^(?:p3|low|lowest|niedrig|gering|baja)$/i, 3],
];
const NO_PRIORITY = /^(?:p4|none|no priority|keine|ninguna|0|-)$/i;
/** 31/12/2026, 12-31-26, 31.12.26 */
const NUMERIC_DATE = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?=$|[\s,T])/;

/** Null if there is nothing but a header. */
export function readTable(text: string, name: string): ImportTable | null {
  const tables = [',', ';', '\t'].map((separator) => parseCsv(text, separator));
  const [header, ...rows] = tables.reduce((best, table) => ((table[0]?.length ?? 0) > (best[0]?.length ?? 0) ? table : best));
  if (!header || rows.length === 0) {
    return null;
  }
  return { name, columns: header.map((column, index) => column.trim() || `#${index + 1}`), rows };
}

const cellsOf = (table: ImportTable, column: number | undefined) =>
  column === undefined ? [] : table.rows.map((row) => row[column]?.trim() ?? '').filter(Boolean);

/** The order the dates of a column show by themselves (31/12); null if they could be read both ways. */
export function dateOrder(table: ImportTable, column: number | undefined): 'dayFirst' | 'monthFirst' | 'any' | null {
  const dates = cellsOf(table, column).map((cell) => cell.match(NUMERIC_DATE)).filter((match) => match && match[2] !== '.');
  if (dates.length === 0) {
    return 'any';
  }
  if (dates.some((match) => Number(match![1]) > 12)) {
    return 'dayFirst';
  }
  return dates.some((match) => Number(match![3]) > 12) ? 'monthFirst' : null;
}

/** Fields by the names of the columns. */
export function guessFields(columns: string[]): TableChoice['fields'] {
  const fields: TableChoice['fields'] = {};
  const taken = new Set<number>();
  for (const field of TABLE_FIELDS) {
    for (const pattern of COLUMN_NAMES[field]) {
      const column = columns.findIndex((name, index) => !taken.has(index) && pattern.test(name));
      if (column >= 0) {
        fields[field] = column;
        taken.add(column);
        break;
      }
    }
  }
  return fields;
}

function readDate(text: string, monthFirst: boolean, language: string, today: Date): Date | null {
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const instant = Date.parse(text);
    return Number.isNaN(instant) ? null : new Date(instant);
  }
  const written = text.replace(NUMERIC_DATE, (_, first: string, separator: string, second: string, year: string) => {
    const [day, month] = monthFirst && separator !== '.' ? [second, first] : [first, second];
    return `${day}.${month}.${year.length === 2 ? `20${year}` : year}`;
  });
  const date = parseDateText(written.replace(/(\.\d{4}),/, '$1'), language, today);
  return date && wallTimeToLocal(date.wallTime);
}

/** One source for each list named in the table; empty without a column for the title. */
export function readTableTodos(table: ImportTable, { fields, monthFirst }: TableChoice, language: string, today = new Date()): ImportSource[] {
  if (fields.title === undefined) {
    return [];
  }
  const order = dateOrder(table, fields.due);
  const isMonthFirst = order === null ? monthFirst : order === 'monthFirst';
  const lists = new Map<string, ImportSource>();
  const seen = new Map<string, number>();

  for (const row of table.rows) {
    const cell = (field: TableField) => row[fields[field] ?? -1]?.trim() ?? '';
    const title = cell('title');
    if (!title) {
      continue;
    }
    const name = cell('list') || table.name;
    const list = lists.get(name) ?? { name, events: [], todos: [], issues: [] };
    lists.set(name, list);

    // There is no id to rely on, so a to-do is known by its list and title.
    const path = `table:${name}/${title}`;
    const count = (seen.get(path) ?? 0) + 1;
    seen.set(path, count);

    const description = [cell('notes')];
    const dateText = cell('due');
    const due = dateText ? readDate(dateText, isMonthFirst, language, today) : null;
    if (dateText && !due) {
      const repeats = isRepeatingText(dateText);
      list.issues.push({ kind: repeats ? 'todoRepeat' : 'dateUnreadable', title });
      description.push(repeats ? `↻ ${dateText}` : dateText);
    }
    const priority = cell('priority');
    const impact = IMPACT.find(([pattern]) => pattern.test(priority))?.[1];
    if (priority && impact === undefined && !NO_PRIORITY.test(priority)) {
      // Numbers mean something else in every app.
      description.push(`${table.columns[fields.priority!]}: ${priority}`);
    }
    const tags = cell('tags').split(/[,;|]/).map((tag) => tag.trim().replace(/^[#@]/, '')).filter(Boolean);
    const completed = cell('completed');

    const todo: ImportedTodo = {
      uid: count > 1 ? `${path}#${count}` : path,
      title,
      description: description.filter(Boolean).join('\n\n') || undefined,
      due: due ?? undefined,
      // Some apps write the day it was done instead of "yes".
      completed: DONE.test(completed) || (completed !== '' && readDate(completed, isMonthFirst, language, today) !== null),
      impact,
      tags: tags.length > 0 ? tags : undefined,
    };
    list.todos.push(todo);
  }
  return [...lists.values()];
}
