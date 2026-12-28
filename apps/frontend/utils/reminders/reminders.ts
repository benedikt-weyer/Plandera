/**
 * Works out which reminders are due. Runs only on the user's device, on data
 * that is already decrypted there: the server never learns about reminders.
 */

import { addDays, addMinutes, endOfDay, format, startOfDay } from 'date-fns';
import type { CanDoItemDecrypted } from '@/utils/api/types';
import { filterEventsForRange } from '@/utils/calendar/calendar';
import type { CalendarEvent } from '@/utils/calendar/calendar-types';
import { getChildEventsForGroupInstance } from '@/utils/calendar/event-groups';

/** Minutes before the start, or no reminder at all. */
export type ReminderChoice = number | 'none';

export interface ReminderSettings {
  enabled: boolean;
  /** For events that have no choice of their own. */
  beforeEvents: ReminderChoice;
  /** "HH:mm": when to remind of whole-day events and of to-dos due on a day. */
  dayTime: string;
  tasks: boolean;
}

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
  enabled: true,
  beforeEvents: 10,
  dayTime: '09:00',
  tasks: true,
};

const DAY = 24 * 60;

export const TIMED_REMINDER_CHOICES = [0, 5, 10, 15, 30, 60, 2 * 60, DAY, 7 * DAY];
export const WHOLE_DAY_REMINDER_CHOICES = [0, DAY, 2 * DAY, 7 * DAY];

/** Whole-day events are reminded of in days, so a choice in minutes means "on the day". */
export const wholeDayChoice = (minutes: number) => Math.floor(minutes / DAY) * DAY;

/** A timed reminder is still worth showing this long after the start. */
const LATE_MINUTES = 5;

export interface Reminder {
  /** The same for the same reminder on every check; changes when the event is moved. */
  key: string;
  kind: 'event' | 'task';
  title: string;
  location?: string;
  start: Date;
  /** Only for events with a time. */
  end?: Date;
  wholeDay: boolean;
  /** Shown from `at` on, unless it is already later than `until`. */
  at: Date;
  until: Date;
}

const atDayTime = (day: Date, dayTime: string, daysBefore = 0) => {
  const [hours, minutes] = dayTime.split(':').map(Number);
  const at = addDays(startOfDay(day), -daysBefore);
  at.setHours(hours || 0, minutes || 0, 0, 0);
  return at;
};

/** Due dates without a time are stored as midnight, by older versions as midnight in UTC. */
const isWholeDay = (due: Date) =>
  due.getTime() === startOfDay(due).getTime() || due.getTime() % (DAY * 60_000) === 0;

function occurrencesBetween(events: CalendarEvent[], from: Date, to: Date): CalendarEvent[] {
  const found = filterEventsForRange(events, from, to);
  // Events inside a repeating group repeat with it, but only the group has the rule.
  const inGroups = found
    .filter((event) => event.is_group_event && event.id.includes('-recurrence-'))
    .flatMap((group) => getChildEventsForGroupInstance(group, events));
  return [...found, ...inGroups];
}

/** The reminders that are or become due from `now` to `to`, soonest first. */
export function upcomingReminders(
  { events, tasks }: { events: CalendarEvent[]; tasks: CanDoItemDecrypted[] },
  settings: ReminderSettings,
  now: Date,
  to: Date,
): Reminder[] {
  if (!settings.enabled) return [];

  const reminders = new Map<string, Reminder>();
  const add = (reminder: Omit<Reminder, 'key'>, id: string) => {
    if (reminder.at > to || reminder.until < now) return;
    const key = [id, reminder.start.getTime(), reminder.at.getTime()].join('|');
    reminders.set(key, { ...reminder, key });
  };

  const choiceFor = (event: CalendarEvent) => event.reminder ?? settings.beforeEvents;
  const longest = Math.max(0, ...events.map(choiceFor).filter((choice) => choice !== 'none'));
  const doneTasks = new Set(tasks.filter((task) => task.completed).map((task) => task.id));

  for (const event of occurrencesBetween(events, startOfDay(now), addMinutes(to, longest))) {
    const choice = choiceFor(event);
    if (choice === 'none' || (event.task_id && doneTasks.has(event.task_id))) continue;

    const start = new Date(event.start_time);
    const id = event.id.split('-recurrence-')[0];
    const common = { kind: 'event' as const, title: event.title, location: event.location || undefined, start };
    if (event.all_day) {
      const at = atDayTime(start, settings.dayTime, wholeDayChoice(choice) / DAY);
      add({ ...common, wholeDay: true, at, until: endOfDay(start) }, id);
    } else {
      add({
        ...common,
        end: new Date(event.end_time),
        wholeDay: false,
        at: addMinutes(start, -choice),
        until: addMinutes(start, LATE_MINUTES),
      }, id);
    }
  }

  for (const task of settings.tasks ? tasks : []) {
    if (!task.due_date || task.completed) continue;
    const start = new Date(task.due_date);
    if (Number.isNaN(start.getTime())) continue;
    const wholeDay = isWholeDay(start);
    add({
      kind: 'task',
      title: task.content,
      start,
      wholeDay,
      at: wholeDay
        ? atDayTime(start, settings.dayTime)
        : addMinutes(start, settings.beforeEvents === 'none' ? 0 : -settings.beforeEvents),
      until: endOfDay(start),
    }, task.id);
  }

  return [...reminders.values()].sort((a, b) => a.at.getTime() - b.at.getTime());
}

export interface Notice {
  key: string;
  title: string;
  body: string;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** What to show: one notice for each thing with a time, one for all that belongs to a whole day. */
export function noticesFor(due: Reminder[], t: Translate, dayName: (day: Date) => string): Notice[] {
  const time = (date: Date) => format(date, 'HH:mm');
  const describe = (reminder: Reminder) => {
    const day = dayName(reminder.start);
    if (reminder.kind === 'task') {
      return t('reminders.due', { when: reminder.wholeDay ? day : `${day}, ${time(reminder.start)}` });
    }
    const when = reminder.end ? `${day}, ${time(reminder.start)} – ${time(reminder.end)}` : day;
    return [when, reminder.location].filter(Boolean).join('\n');
  };

  const timed = due.filter((reminder) => !reminder.wholeDay);
  const wholeDay = due.filter((reminder) => reminder.wholeDay);
  // What has a time comes last, so that it ends up on top
  const single = wholeDay.length === 1 ? [...wholeDay, ...timed] : timed;
  const notices = single.map((reminder) => ({ key: reminder.key, title: reminder.title, body: describe(reminder) }));

  if (wholeDay.length > 1) {
    const listed = wholeDay.slice(0, 5).map((reminder) => `${reminder.title} (${dayName(reminder.start)})`);
    if (wholeDay.length > listed.length) {
      listed.push(t('reminders.more', { count: wholeDay.length - listed.length }));
    }
    notices.unshift({
      key: `day|${wholeDay[0].key}`,
      title: t('reminders.several', { count: wholeDay.length }),
      body: listed.join('\n'),
    });
  }
  return notices;
}
