import { addDays, format, isSameDay, startOfDay } from 'date-fns';

import { filterEventsForRange } from '@/utils/calendar/calendar';
import type { CalendarEvent } from '@/utils/calendar/calendar-types';
import { getChildEventsForGroupInstance } from '@/utils/calendar/event-groups';

const RECURRENCE = '-recurrence-';

/** Everything that happens on a day, repeated dates included. */
export function eventsOfDay(events: CalendarEvent[], day: Date): CalendarEvent[] {
  const from = startOfDay(day);
  const to = new Date(addDays(from, 1).getTime() - 1);
  const found = filterEventsForRange(events, from, to);
  // Events inside a repeating group repeat with it, but only the group has the rule.
  const inGroups = found
    .filter((event) => event.is_group_event && event.id.includes(RECURRENCE))
    .flatMap((group) => getChildEventsForGroupInstance(group, events));
  const all = new Map([...found, ...inGroups].map((event) => [event.id, event]));
  return [...all.values()]
    .filter((event) => {
      const start = new Date(event.start_time);
      const end = new Date(event.end_time);
      return start <= to && (end > from || start >= from);
    })
    .sort((a, b) => Number(b.all_day) - Number(a.all_day) || a.start_time.localeCompare(b.start_time));
}

/** An event drawn on the day's column: minutes from midnight, cut off at the day's ends. */
export function minutesOnDay(event: CalendarEvent, day: Date): { from: number; to: number } {
  const start = new Date(event.start_time);
  const end = new Date(event.end_time);
  const from = isSameDay(start, day) || start > day ? start.getHours() * 60 + start.getMinutes() : 0;
  const to = isSameDay(end, day) ? end.getHours() * 60 + end.getMinutes() : 24 * 60;
  return { from, to: Math.max(to, from) };
}

/** Shown in the row above the hours: whole days, and whatever covers this day completely. */
export const isWholeDayOn = (event: CalendarEvent, day: Date) => {
  const from = startOfDay(day);
  return event.all_day || (new Date(event.start_time) <= from && new Date(event.end_time) >= addDays(from, 1));
};

export const dayKey = (day: Date) => format(day, 'yyyy-MM-dd');
export const dayFromKey = (key: string) => new Date(`${key}T00:00:00`);
