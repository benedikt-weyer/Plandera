/**
 * Reads calendar files (iCalendar, RFC 5545), for calendars shown from an
 * address and for the import. What a file holds but Plandera cannot show is
 * reported in `issues` instead of being dropped or shown wrongly.
 */
import { addDays, differenceInCalendarDays, endOfDay, startOfDay } from 'date-fns';
import type { CalendarEvent } from './calendar-types';
import { occurrences, serializeRecurrencePattern } from './recurrence';
import { parseRRule } from './rrule';
import { namedZone, runsParallelToLocalTime, type ZoneOffset } from './time-zones';

/** How long an event without a length is shown. */
const DEFAULT_DURATION_MS = 30 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export type IcsIssueKind =
  /** No readable start: the entry is left out. */
  | 'unreadable'
  /** Repeats in a way Plandera has no rule for: only the first date is taken. */
  | 'repeatUnsupported'
  /** A repeating to-do: only taken once. */
  | 'todoRepeat'
  /** Unknown time zone: the time is taken as local time. */
  | 'unknownZone'
  /** The clocks there change on other days than here. */
  | 'otherClockChange';

export interface IcsIssue {
  kind: IcsIssueKind;
  title: string;
}

export interface IcsEvent {
  /** Stable across exports; one moved date of a series has its own. */
  uid: string;
  title: string;
  description?: string;
  location?: string;
  start: Date;
  end: Date;
  allDay: boolean;
  /** In the stored form of `recurrence_rule`. */
  recurrenceRule?: string;
  recurrenceException?: string[];
  created?: Date;
  modified?: Date;
}

export interface IcsTodo {
  uid: string;
  parentUid?: string;
  title: string;
  description?: string;
  due?: Date;
  completed: boolean;
  /** 0 to 10, like a task's impact. */
  impact?: number;
  tags?: string[];
}

export interface IcsCalendar {
  name?: string;
  events: IcsEvent[];
  todos: IcsTodo[];
  issues: IcsIssue[];
}

interface Property {
  name: string;
  params: Record<string, string>;
  value: string;
}

interface Component {
  name: string;
  properties: Property[];
  children: Component[];
}

/** Lines of the file; a line that starts with a space continues the one before. */
function unfold(text: string): string[] {
  return text
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

/** `NAME;PARAM=value;PARAM="quoted: value":the value` */
function parseLine(line: string): Property | null {
  const match = line.match(/^([\w-]+)((?:;[\w-]+=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):(.*)$/);
  if (!match) {
    return null;
  }
  const params: Record<string, string> = {};
  for (const [, key, value] of match[2].matchAll(/;([\w-]+)=((?:"[^"]*"|[^";:])*)/g)) {
    params[key.toUpperCase()] = value.replace(/"/g, '');
  }
  return { name: match[1].toUpperCase(), params, value: match[3] };
}

function parseComponents(text: string): Component {
  const root: Component = { name: 'ROOT', properties: [], children: [] };
  const open = [root];
  for (const line of unfold(text)) {
    const property = parseLine(line);
    if (!property) {
      continue;
    }
    const current = open[open.length - 1];
    if (property.name === 'BEGIN') {
      const child: Component = { name: property.value.trim().toUpperCase(), properties: [], children: [] };
      current.children.push(child);
      open.push(child);
    } else if (property.name === 'END') {
      if (open.length > 1) {
        open.pop();
      }
    } else {
      current.properties.push(property);
    }
  }
  return root;
}

const find = (component: Component, name: string) => component.properties.find((property) => property.name === name);
const findAll = (component: Component, name: string) => component.properties.filter((property) => property.name === name);

const unescapeText = (value: string) =>
  value.replace(/\\([\\;,nN])/g, (_, char: string) => (char === 'n' || char === 'N' ? '\n' : char));

const HTML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Some calendars (Google) write their descriptions as HTML. */
function htmlToText(value: string): string {
  if (!/<\/?(?:a|b|br|div|html-blob|i|li|ol|p|span|strong|u|ul)\b[^>]*>/i.test(value)) {
    return value;
  }
  return value
    .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&(#39|\w+);/g, (entity, name: string) => HTML_ENTITIES[name] ?? entity)
    .replace(/\n{3,}/g, '\n\n');
}

function text(component: Component, name: string): string | undefined {
  const value = find(component, name)?.value;
  return (value && unescapeText(value).trim()) || undefined;
}

/** A date or time as written, before its zone is applied. */
interface WallTime {
  /** As if it were UTC. */
  time: number;
  dateOnly: boolean;
  utc: boolean;
}

function parseWallTime(value: string): WallTime | null {
  const match = value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!match) {
    return null;
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? 0));
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  return {
    time: Date.UTC(year, month - 1, day, hour, minute, second),
    dateOnly: match[4] === undefined,
    utc: match[7] === 'Z',
  };
}

/** `-0800`, `+0530` in minutes. */
function parseOffset(value: string | undefined): number | null {
  const match = value?.trim().match(/^([+-])(\d{2})(\d{2})/);
  return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : null;
}

/** A Date with the wall-clock fields as local time. */
const toLocalFields = (time: number) => {
  const wall = new Date(time);
  return new Date(
    wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(),
    wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(),
  );
};

/** The zone a file describes itself, for names only its own program knows (Outlook's "W. Europe Standard Time"). */
function describedZone(timezone: Component): ZoneOffset | null {
  const phases = timezone.children.flatMap((phase) => {
    const start = parseWallTime(find(phase, 'DTSTART')?.value ?? '');
    const offset = parseOffset(find(phase, 'TZOFFSETTO')?.value);
    if (!start || offset === null) {
      return [];
    }
    let first = toLocalFields(start.time);
    const rrule = find(phase, 'RRULE')?.value;
    // Outlook starts all its rules in January 1601, whatever month they are for.
    const month = Number(rrule?.match(/BYMONTH=(\d+)/)?.[1] ?? 0);
    if (month > 0) {
      first = new Date(first.getFullYear(), month - 1, 1, first.getHours(), first.getMinutes(), first.getSeconds());
    }
    return [{ first, offset, pattern: rrule ? parseRRule(rrule, first) : null }];
  });
  if (phases.length === 0) {
    return null;
  }

  return (wallTime) => {
    const local = toLocalFields(wallTime);
    let latest = -Infinity;
    let offset: number | null = null;
    for (const phase of phases) {
      const starts = phase.pattern
        ? occurrences(phase.first, phase.pattern, addDays(local, -400))
        : [phase.first];
      for (const start of starts) {
        if (start > local) {
          break;
        }
        if (start.getTime() >= latest) {
          latest = start.getTime();
          offset = phase.offset;
        }
      }
    }
    // Before the first described change: whatever the file names first.
    return offset ?? phases[0].offset;
  };
}

/** `P1DT2H30M`, `-PT15M` in milliseconds. */
function parseDuration(value: string | undefined): number | null {
  const match = value?.trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!match) {
    return null;
  }
  const [weeks, days, hours, minutes, seconds] = match.slice(2).map((part) => Number(part ?? 0));
  return (match[1] === '-' ? -1 : 1) * ((((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

/** Whether a text is a calendar file at all. */
export const isIcsText = (value: string) => /^﻿?\s*BEGIN:VCALENDAR/i.test(value);

export function parseIcs(icsText: string): IcsCalendar {
  const root = parseComponents(icsText);
  const calendars = root.children.filter((component) => component.name === 'VCALENDAR');
  const issues: IcsIssue[] = [];
  const events: IcsEvent[] = [];
  const todos: IcsTodo[] = [];

  for (const calendar of calendars) {
    const described = new Map<string, Component>();
    for (const timezone of calendar.children.filter((component) => component.name === 'VTIMEZONE')) {
      const tzid = find(timezone, 'TZID')?.value.trim();
      if (tzid) {
        described.set(tzid, timezone);
      }
    }
    const zones = new Map<string, ZoneOffset | null>();
    const parallel = new Map<string, boolean>();
    const zoneOf = (tzid: string): ZoneOffset | null => {
      if (!zones.has(tzid)) {
        const timezone = described.get(tzid);
        zones.set(tzid, namedZone(tzid) ?? (timezone ? describedZone(timezone) : null));
      }
      return zones.get(tzid)!;
    };

    /** One value of a date property as an instant; dates without a zone are local. */
    const toInstant = (wall: WallTime, tzid: string | undefined): Date => {
      if (wall.utc) {
        return new Date(wall.time);
      }
      const zone = tzid && !wall.dateOnly ? zoneOf(tzid) : null;
      return zone ? new Date(wall.time - zone(wall.time) * 60_000) : toLocalFields(wall.time);
    };
    const readDate = (component: Component, name: string) => {
      const property = find(component, name);
      const wall = property && parseWallTime(property.value);
      return wall ? { wall, tzid: property.params.TZID, instant: toInstant(wall, property.params.TZID) } : null;
    };
    const readDates = (component: Component, name: string): Date[] =>
      findAll(component, name).flatMap((property) =>
        property.value.split(',').flatMap((value) => {
          const wall = parseWallTime(value.split('/')[0]);
          return wall ? [toInstant(wall, property.params.TZID)] : [];
        }),
      );

    /** Series by uid, to take out the dates that were moved or cancelled on their own. */
    const series = new Map<string, IcsEvent>();
    const replacedDates: { uid: string; date: Date }[] = [];

    for (const component of calendar.children.filter(({ name }) => name === 'VEVENT')) {
      const title = text(component, 'SUMMARY') ?? '';
      const start = readDate(component, 'DTSTART');
      const seriesUid = text(component, 'UID') ?? `${title}|${find(component, 'DTSTART')?.value}`;
      const replaces = readDate(component, 'RECURRENCE-ID');
      if (replaces) {
        replacedDates.push({ uid: seriesUid, date: replaces.instant });
      }
      if (find(component, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED') {
        continue;
      }
      if (!start) {
        issues.push({ kind: 'unreadable', title });
        continue;
      }
      if (start.tzid && !start.wall.dateOnly && !start.wall.utc && !zoneOf(start.tzid)) {
        issues.push({ kind: 'unknownZone', title });
      }

      const allDay = start.wall.dateOnly;
      const endDate = readDate(component, 'DTEND');
      const duration = endDate
        ? endDate.instant.getTime() - start.instant.getTime()
        : parseDuration(find(component, 'DURATION')?.value);
      let end: Date;
      if (allDay) {
        // The end day of a whole-day event is not part of it any more.
        const days = duration === null ? 1 : Math.max(1, Math.round(duration / DAY_MS));
        end = endOfDay(addDays(start.instant, days - 1));
      } else {
        end = new Date(start.instant.getTime() + (duration && duration > 0 ? duration : DEFAULT_DURATION_MS));
      }

      const description = text(component, 'DESCRIPTION');
      const url = text(component, 'URL');
      const event: IcsEvent = {
        uid: replaces ? `${seriesUid}#${replaces.instant.toISOString()}` : seriesUid,
        title,
        description: [description && htmlToText(description).trim(), url && !description?.includes(url) ? url : undefined]
          .filter(Boolean)
          .join('\n\n') || undefined,
        location: text(component, 'LOCATION'),
        start: allDay ? startOfDay(start.instant) : start.instant,
        end,
        allDay,
        created: readDate(component, 'CREATED')?.instant,
        modified: readDate(component, 'LAST-MODIFIED')?.instant,
      };

      const rrules = findAll(component, 'RRULE');
      if (!replaces && rrules.length > 0) {
        const dayShift = differenceInCalendarDays(start.instant, toLocalFields(start.wall.time));
        const pattern = rrules.length === 1 && findAll(component, 'EXRULE').length === 0
          ? parseRRule(rrules[0].value, start.instant, dayShift)
          : null;
        if (pattern) {
          event.recurrenceRule = serializeRecurrencePattern(pattern);
          const exceptions = readDates(component, 'EXDATE').map((date) => date.toISOString());
          if (exceptions.length > 0) {
            event.recurrenceException = exceptions;
          }
          series.set(seriesUid, event);
          if (start.tzid && !start.wall.utc) {
            const zone = zoneOf(start.tzid);
            if (zone && !parallel.has(start.tzid)) {
              parallel.set(start.tzid, runsParallelToLocalTime(zone, new Date().getFullYear()));
            }
            if (parallel.get(start.tzid) === false) {
              issues.push({ kind: 'otherClockChange', title });
            }
          }
        } else {
          issues.push({ kind: 'repeatUnsupported', title });
        }
      }
      events.push(event);

      // Single extra dates of a series become events of their own.
      if (!replaces) {
        const length = event.end.getTime() - event.start.getTime();
        for (const extra of readDates(component, 'RDATE')) {
          if (extra.getTime() !== event.start.getTime()) {
            events.push({
              ...event,
              uid: `${seriesUid}#${extra.toISOString()}`,
              start: extra,
              end: new Date(extra.getTime() + length),
              recurrenceRule: undefined,
              recurrenceException: undefined,
            });
          }
        }
      }
    }

    for (const { uid, date } of replacedDates) {
      const event = series.get(uid);
      if (event) {
        event.recurrenceException = [...(event.recurrenceException ?? []), date.toISOString()];
      }
    }

    for (const component of calendar.children.filter(({ name }) => name === 'VTODO')) {
      const title = text(component, 'SUMMARY');
      const status = find(component, 'STATUS')?.value.trim().toUpperCase();
      if (status === 'CANCELLED') {
        continue;
      }
      if (!title) {
        issues.push({ kind: 'unreadable', title: '' });
        continue;
      }
      if (find(component, 'RRULE')) {
        issues.push({ kind: 'todoRepeat', title });
      }
      // 1 is the highest priority, 9 the lowest, 0 means none.
      const priority = Number(find(component, 'PRIORITY')?.value ?? 0);
      const parent = findAll(component, 'RELATED-TO').find(({ params }) => (params.RELTYPE ?? 'PARENT').toUpperCase() === 'PARENT');
      const description = text(component, 'DESCRIPTION');
      const tags = findAll(component, 'CATEGORIES')
        .flatMap(({ value }) => value.split(/(?<!\\),/))
        .map((tag) => unescapeText(tag).trim())
        .filter(Boolean);
      todos.push({
        uid: text(component, 'UID') ?? title,
        parentUid: parent && unescapeText(parent.value).trim(),
        title,
        description: description && htmlToText(description).trim(),
        due: readDate(component, 'DUE')?.instant,
        completed: status === 'COMPLETED' || !!find(component, 'COMPLETED'),
        impact: priority >= 1 && priority <= 9 ? 10 - priority : undefined,
        tags: tags.length > 0 ? tags : undefined,
      });
    }
  }

  return {
    name: calendars.map((calendar) => text(calendar, 'X-WR-CALNAME') ?? text(calendar, 'NAME')).find(Boolean),
    events,
    todos,
    issues,
  };
}

/** The events of a calendar file, as the calendar shows them (read-only). */
export function parseICSData(icsData: string, calendarId: string): CalendarEvent[] {
  const now = new Date().toISOString();
  return parseIcs(icsData).events.map((event) => ({
    id: `ics-${calendarId}-${event.uid}`,
    title: event.title || 'Untitled Event',
    description: event.description,
    location: event.location,
    start_time: event.start.toISOString(),
    end_time: event.end.toISOString(),
    all_day: event.allDay,
    calendar_id: calendarId,
    recurrence_rule: event.recurrenceRule,
    recurrence_exception: event.recurrenceException,
    created_at: event.created?.toISOString() ?? now,
    updated_at: event.modified?.toISOString() ?? now,
    user_id: '',
  }));
}

/**
 * Fetch ICS calendar from URL (client-side)
 * Note: This requires CORS-enabled URLs. The calendar provider must allow cross-origin requests.
 */
export async function fetchICSCalendar(url: string): Promise<string> {
  try {
    // Fetch directly from the ICS URL (requires CORS support)
    const response = await fetch(url, {
      method: 'GET',
      // Add a reasonable timeout
      signal: AbortSignal.timeout(30000) // 30 second timeout
    });
    
    if (!response.ok) {
      if (response.status === 0 || response.type === 'opaque') {
        throw new Error('CORS_ERROR: The calendar URL does not allow cross-origin requests. Please use a CORS-enabled calendar URL or contact your calendar provider.');
      }
      throw new Error(`Failed to fetch ICS calendar: ${response.status} ${response.statusText}`);
    }
    
    const icsData = await response.text();
    
    // Basic validation to ensure it's actually ICS data
    if (!icsData.includes('BEGIN:VCALENDAR')) {
      throw new Error('Invalid ICS file format - the URL does not point to a valid calendar file');
    }
    
    return icsData;
  } catch (error) {
    console.error('Error fetching ICS calendar:', error);
    
    // Handle network errors that might be CORS-related
    if (error instanceof TypeError && error.message.includes('Failed to fetch')) {
      throw new Error('CORS_ERROR: Unable to fetch calendar - this is likely due to CORS restrictions. Please ensure your calendar URL supports cross-origin requests.');
    }
    
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Request timeout - calendar URL took too long to respond');
    }
    
    throw error;
  }
}

/**
 * Fetch and parse ICS calendar
 */
export async function fetchAndParseICSCalendar(url: string, calendarId: string): Promise<CalendarEvent[]> {
  try {
    const icsData = await fetchICSCalendar(url);
    return parseICSData(icsData, calendarId);
  } catch (error) {
    console.error('Error fetching and parsing ICS calendar:', error);
    throw error;
  }
}
