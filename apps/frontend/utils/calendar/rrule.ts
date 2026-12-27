/** Reads the repeat rules of calendar files (RFC 5545 RRULE) into Plandera's own pattern. */
import { endOfDay } from 'date-fns';
import { RecurrenceFrequency, type RecurrencePattern } from './calendar-types';
import { occurrences } from './recurrence';

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const FREQUENCIES: Record<string, RecurrenceFrequency> = {
  DAILY: RecurrenceFrequency.Daily,
  WEEKLY: RecurrenceFrequency.Weekly,
  MONTHLY: RecurrenceFrequency.Monthly,
  YEARLY: RecurrenceFrequency.Yearly,
};
const MAX_COUNT = 20_000;
const KNOWN_PARTS = ['FREQ', 'INTERVAL', 'UNTIL', 'COUNT', 'WKST', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS'];

/** `20250729`, `20250729T150000` (local) or `20250729T150000Z`. A bare date means its whole day. */
function parseUntil(value: string): Date | undefined {
  const match = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!match) {
    return undefined;
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? 0));
  if (match[4] === undefined) {
    return endOfDay(new Date(year, month - 1, day));
  }
  return match[7]
    ? new Date(Date.UTC(year, month - 1, day, hour, minute, second))
    : new Date(year, month - 1, day, hour, minute, second);
}

/**
 * The pattern of a rule, or null if Plandera cannot repeat an event that way
 * (better no repetition than a wrong one). `start` is the first occurrence;
 * `dayShift` is by how many days its local date differs from the date in the
 * event's own time zone, which the rule's weekdays refer to.
 */
export function parseRRule(rrule: string, start: Date, dayShift = 0): RecurrencePattern | null {
  const parts = new Map<string, string>();
  for (const part of rrule.trim().toUpperCase().split(';')) {
    const [key, value] = part.split('=');
    if (key && value) {
      parts.set(key, value);
    }
  }
  if ([...parts.keys()].some((key) => !KNOWN_PARTS.includes(key))) {
    return null;
  }

  const frequency = FREQUENCIES[parts.get('FREQ') ?? ''];
  const interval = Number(parts.get('INTERVAL') ?? 1);
  if (!frequency || !Number.isInteger(interval) || interval < 1) {
    return null;
  }
  const pattern: RecurrencePattern = { frequency, interval };
  const isMonthBased = frequency === RecurrenceFrequency.Monthly || frequency === RecurrenceFrequency.Yearly;
  const numbers = (key: string) => parts.get(key)?.split(',').map(Number);

  const until = parts.get('UNTIL');
  if (until) {
    pattern.endDate = parseUntil(until);
    if (!pattern.endDate) {
      return null;
    }
  }

  // Yearly in the start's own month says nothing new; other months are not supported.
  const months = numbers('BYMONTH');
  if (months && !(frequency === RecurrenceFrequency.Yearly && months.length === 1 && months[0] === start.getMonth() + 1)) {
    return null;
  }

  const monthDays = numbers('BYMONTHDAY');
  if (monthDays) {
    // Yearly without a month would mean that day of every month.
    const everyMonth = frequency === RecurrenceFrequency.Yearly && !months;
    if (!isMonthBased || everyMonth || parts.has('BYDAY') || parts.has('BYSETPOS')) {
      return null;
    }
    if (monthDays.length > 1 || monthDays[0] !== start.getDate() - dayShift) {
      if (dayShift !== 0) {
        return null;
      }
      pattern.monthDays = monthDays;
    }
  }

  const byDay = parts.get('BYDAY')?.split(',').map((entry) => entry.match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/));
  if (byDay) {
    if (byDay.some((match) => !match)) {
      return null;
    }
    const days = byDay.map((match) => WEEKDAYS.indexOf(match![2]));
    const ordinals = byDay.flatMap((match) => (match![1] ? [Number(match![1])] : []));

    if (isMonthBased) {
      const setPositions = numbers('BYSETPOS');
      // "First Monday and second Tuesday" has no single list of positions.
      const mixedOrdinals = ordinals.length > 0 && (ordinals.length !== days.length || new Set(days).size > 1);
      // Yearly without a month counts weekdays through the whole year.
      const wholeYear = frequency === RecurrenceFrequency.Yearly && !months;
      if (dayShift !== 0 || mixedOrdinals || wholeYear || (ordinals.length > 0 && setPositions)) {
        return null;
      }
      pattern.daysOfWeek = [...new Set(days)];
      pattern.positions = ordinals.length > 0 ? ordinals : setPositions;
    } else {
      if (ordinals.length > 0 || parts.has('BYSETPOS')) {
        return null;
      }
      if (frequency === RecurrenceFrequency.Daily) {
        // "Every day, but only on weekdays" is a weekly rule.
        if (interval !== 1) {
          return null;
        }
        pattern.frequency = RecurrenceFrequency.Weekly;
      }
      pattern.daysOfWeek = [...new Set(days.map((day) => (day + dayShift + 7) % 7))].sort();
    }
  } else if (parts.has('BYSETPOS')) {
    return null;
  }

  if (parts.get('WKST') === 'SU' && interval > 1 && frequency === RecurrenceFrequency.Weekly) {
    pattern.weekStart = 0;
  }

  // "Ends after n times" becomes the date of the last one.
  if (parts.has('COUNT')) {
    const count = Number(parts.get('COUNT'));
    if (!Number.isInteger(count) || count < 1) {
      return null;
    }
    let seen = 0;
    // A count beyond any real calendar is as good as endless.
    for (const date of occurrences(start, pattern)) {
      seen += 1;
      if (seen === count) {
        pattern.endDate = date;
        break;
      }
      if (seen >= MAX_COUNT) {
        break;
      }
    }
  }
  return pattern;
}
