/**
 * When a recurring event happens. Everything that expands, splits or stores a
 * series goes through here, so no part of a rule gets lost on the way.
 *
 * The meaning follows RFC 5545 (iCalendar): the start is always the first
 * occurrence, and a month without the wanted day (the 31st, 29 February) is
 * skipped. Occurrences keep the time of day of the start in local time.
 */
import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  differenceInCalendarMonths,
  endOfDay,
  getDaysInMonth,
  isSameDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { RecurrenceFrequency, type RecurrencePattern } from './calendar-types';

/** A rule that never matches again (30 February) stops here instead of looping forever. */
const MAX_EMPTY_PERIODS = 1000;

/** The stored form of a pattern (`recurrence_rule`). */
export function serializeRecurrencePattern(pattern: RecurrencePattern): string {
  return JSON.stringify({
    frequency: pattern.frequency,
    interval: pattern.interval,
    end_date: pattern.endDate?.toISOString(),
    days_of_week: pattern.daysOfWeek,
    positions: pattern.positions,
    month_days: pattern.monthDays,
    week_start: pattern.weekStart,
  });
}

/** The pattern of a stored JSON rule, or undefined if it does not repeat. */
export function deserializeRecurrencePattern(rule: any): RecurrencePattern | undefined {
  if (!rule?.frequency || rule.frequency === RecurrenceFrequency.None) {
    return undefined;
  }
  return {
    frequency: rule.frequency,
    interval: rule.interval ?? 1,
    endDate: rule.end_date ? new Date(rule.end_date) : undefined,
    daysOfWeek: rule.days_of_week,
    positions: rule.positions,
    monthDays: rule.month_days,
    weekStart: rule.week_start,
  };
}

/** The pattern moved by whole days, for a series that was dragged to another day. */
export function shiftRecurrencePattern(pattern: RecurrencePattern, days: number): RecurrencePattern {
  if (days === 0) {
    return pattern;
  }
  return {
    ...pattern,
    endDate: pattern.endDate && addDays(pattern.endDate, days),
    daysOfWeek: pattern.daysOfWeek?.map((day) => (((day + days) % 7) + 7) % 7),
  };
}

/** Whether this occurrence was taken out of its series. */
export function isExceptionDate(date: Date, exceptions: string[] | undefined): boolean {
  return !!exceptions?.some((exception) => isSameDay(new Date(exception), date));
}

/** The matching days of a month, in order. */
function daysInMonthMatching(month: Date, start: Date, pattern: RecurrencePattern): number[] {
  const length = getDaysInMonth(month);
  const { daysOfWeek, positions, monthDays } = pattern;

  if (daysOfWeek?.length) {
    const matching: number[] = [];
    for (let day = 1; day <= length; day += 1) {
      if (daysOfWeek.includes(new Date(month.getFullYear(), month.getMonth(), day).getDay())) {
        matching.push(day);
      }
    }
    if (!positions?.length) {
      return matching;
    }
    const picked = positions.map((position) => matching.at(position > 0 ? position - 1 : position));
    return [...new Set(picked)].filter((day): day is number => day !== undefined).sort((a, b) => a - b);
  }

  const wanted = monthDays?.length ? monthDays : [start.getDate()];
  return [...new Set(wanted.map((day) => (day > 0 ? day : length + day + 1)))]
    .filter((day) => day >= 1 && day <= length)
    .sort((a, b) => a - b);
}

/**
 * The occurrences of a series, oldest first and endless without an end date.
 * With `from`, periods that lie completely before it may be left out.
 */
export function* occurrences(start: Date, pattern: RecurrencePattern, from?: Date): Generator<Date> {
  const { frequency, endDate } = pattern;
  const interval = Math.max(1, Math.floor(pattern.interval ?? 1));
  const at = (day: Date) =>
    new Date(
      day.getFullYear(), day.getMonth(), day.getDate(),
      start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds(),
    );

  /** Number of the first period worth looking at; one early, so none is missed. */
  const firstPeriod = (elapsed: number, length: number) => (from ? Math.max(0, Math.floor(elapsed / length) - 1) : 0);

  let period: (index: number) => Date[];
  let index = 0;

  switch (frequency) {
    case RecurrenceFrequency.Daily:
      index = firstPeriod(from ? differenceInCalendarDays(from, start) : 0, interval);
      period = (n) => [at(addDays(start, n * interval))];
      break;
    case RecurrenceFrequency.Weekly:
    case RecurrenceFrequency.BiWeekly: {
      const weeks = interval * (frequency === RecurrenceFrequency.BiWeekly ? 2 : 1);
      const weekStartsOn = pattern.weekStart ?? 1;
      const firstWeek = startOfWeek(start, { weekStartsOn });
      const offsets = (pattern.daysOfWeek?.length ? pattern.daysOfWeek : [start.getDay()])
        .map((day) => (day - weekStartsOn + 7) % 7)
        .sort((a, b) => a - b);
      index = firstPeriod(from ? differenceInCalendarDays(from, firstWeek) : 0, weeks * 7);
      period = (n) => offsets.map((offset) => at(addDays(firstWeek, n * weeks * 7 + offset)));
      break;
    }
    case RecurrenceFrequency.Monthly:
    case RecurrenceFrequency.Yearly: {
      const months = interval * (frequency === RecurrenceFrequency.Yearly ? 12 : 1);
      const firstMonth = startOfMonth(start);
      index = firstPeriod(from ? differenceInCalendarMonths(from, firstMonth) : 0, months);
      period = (n) => {
        const month = addMonths(firstMonth, n * months);
        return daysInMonthMatching(month, start, pattern).map((day) => at(addDays(month, day - 1)));
      };
      break;
    }
    default:
      yield start;
      return;
  }

  if (index === 0) {
    yield start;
  }
  for (let empty = 0; empty < MAX_EMPTY_PERIODS; index += 1) {
    empty += 1;
    for (const date of period(index)) {
      if (date <= start) {
        continue;
      }
      if (endDate && date > endDate) {
        return;
      }
      empty = 0;
      yield date;
    }
  }
}

/** The first occurrence on a later day than `day`, or null if the series is over. */
export function nextOccurrence(start: Date, pattern: RecurrencePattern, day: Date, exceptions?: string[]): Date | null {
  const after = endOfDay(day);
  for (const date of occurrences(start, pattern, after)) {
    if (date > after && !isExceptionDate(date, exceptions)) {
      return date;
    }
  }
  return null;
}

/** The last occurrence on an earlier day than `day`, or null if there is none. */
export function previousOccurrence(start: Date, pattern: RecurrencePattern, day: Date, exceptions?: string[]): Date | null {
  const before = startOfDay(day);
  let previous: Date | null = null;
  for (const date of occurrences(start, pattern)) {
    if (date >= before) {
      break;
    }
    if (!isExceptionDate(date, exceptions)) {
      previous = date;
    }
  }
  return previous;
}
