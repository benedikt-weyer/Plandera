/** Wall-clock times of other time zones, as calendar files name them. */

/** Offset of a zone from UTC in minutes, for a wall-clock time given as if it were UTC. */
export type ZoneOffset = (wallTime: number) => number;

const MINUTE = 60_000;
const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(zone: string): Intl.DateTimeFormat | null {
  if (!formatters.has(zone)) {
    let formatter: Intl.DateTimeFormat | null = null;
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: zone, hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
      });
    } catch {
      // Not a zone this browser knows.
    }
    formatters.set(zone, formatter);
  }
  return formatters.get(zone)!;
}

function offsetAt(formatter: Intl.DateTimeFormat, instant: number): number {
  const part = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  const wall = Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
  return Math.round((wall - Math.floor(instant / 1000) * 1000) / MINUTE);
}

function findFormatter(tzid: string): Intl.DateTimeFormat | null {
  const segments = tzid.split('/').filter(Boolean);
  const candidates = [segments.slice(-3), segments.slice(-2), segments.slice(-1)].map((parts) => parts.join('/'));
  return candidates.map(formatterFor).find(Boolean) ?? null;
}

/** What a clock in the zone shows at an instant, as if it were UTC; null for an unknown zone. */
export function wallTimeIn(tzid: string, instant: number): number | null {
  const formatter = findFormatter(tzid);
  return formatter && instant + offsetAt(formatter, instant) * MINUTE;
}

/** A Date with the wall-clock fields as local time. */
export const wallTimeToLocal = (time: number) => {
  const wall = new Date(time);
  return new Date(
    wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(),
    wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(),
  );
};

/**
 * The zone of a TZID such as `Europe/Berlin`, or of a prefixed one such as
 * `/freeassociation.sourceforge.net/Europe/Berlin`; null if it is no such name.
 */
export function namedZone(tzid: string): ZoneOffset | null {
  const formatter = findFormatter(tzid);
  if (!formatter) {
    return null;
  }
  return (wallTime) => {
    // Second look with the first answer: right on both sides of a clock change.
    const guess = offsetAt(formatter, wallTime);
    return offsetAt(formatter, wallTime - guess * MINUTE);
  };
}

/** Whether a zone keeps the same distance to local time all year (else a series can be an hour off for some weeks). */
export function runsParallelToLocalTime(zone: ZoneOffset, year: number): boolean {
  const distances = new Set<number>();
  for (let week = 0; week < 53; week += 1) {
    const wallTime = Date.UTC(year, 0, 1 + week * 7, 12);
    const instant = new Date(wallTime - zone(wallTime) * MINUTE);
    distances.add(zone(wallTime) + instant.getTimezoneOffset());
  }
  return distances.size === 1;
}
