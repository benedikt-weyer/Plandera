/** Dates as people write them ("27 Dec 2026 10:00", "27. Dezember"), as Todoist exports them. */

export interface TextDate {
  /** The date and time as if it were UTC. */
  wallTime: number;
  hasTime: boolean;
}

/** Words that may stand around a date without changing it. */
const FILLERS = new Set(['at', 'on', 'the', 'of', 'um', 'am', 'uhr', 'den', 'a', 'las', 'la', 'el', 'de', 'del', 'à', 'le', 'alle', 'il', 'om', 'kl', 'em', 'às']);
const REPEATING =
  /^(?:ev(?:ery)?!?|each|daily|weekly|monthly|yearly|quarterly|jede[nrsm]?!?|alle|täglich|wöchentlich|monatlich|jährlich|cada!?|tod[oa]s|diario|semanal|mensual|anual|chaque|tous|toutes|ogni|elke|iedere|co|każd\S+|varje|hver|каждый|каждую|каждое|毎|每|매)(?=\s|$|[^a-zäöüß!])/i;

/** Month names of a language (long and short, lower case, without dots) and their numbers from 0. */
function monthNames(language: string): Map<string, number> {
  const names = new Map<string, number>();
  for (const locale of new Set(['en', language.replace('_', '-') || 'en'])) {
    for (const options of [{ month: 'long' }, { month: 'short' }, { month: 'long', day: 'numeric' }] as const) {
      let format: Intl.DateTimeFormat;
      try {
        format = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
      } catch {
        continue;
      }
      for (let month = 0; month < 12; month += 1) {
        const name = format.formatToParts(Date.UTC(2026, month, 1)).find(({ type }) => type === 'month')?.value;
        if (name) {
          names.set(name.toLowerCase().replace(/\./g, ''), month);
        }
      }
    }
  }
  return names;
}

function weekdayNames(language: string): Set<string> {
  const names = new Set<string>();
  for (const locale of new Set(['en', language.replace('_', '-') || 'en'])) {
    for (const weekday of ['long', 'short'] as const) {
      try {
        const format = new Intl.DateTimeFormat(locale, { weekday, timeZone: 'UTC' });
        for (let day = 1; day <= 7; day += 1) {
          names.add(format.format(Date.UTC(2026, 0, day)).toLowerCase().replace(/\./g, ''));
        }
      } catch {
        // Not a language this browser knows.
      }
    }
  }
  return names;
}

/** Whether a text describes a repetition ("every Monday"). */
export const isRepeatingText = (text: string) => REPEATING.test(text.trim());

/** Null if the text is not one certain date. A missing year means the date closest to `today`. */
export function parseDateText(text: string, language: string, today: Date): TextDate | null {
  let rest = text.trim().toLowerCase();
  let hour = 0;
  let minute = 0;
  let hasTime = false;

  const iso = rest.match(/^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/);
  if (iso) {
    return build(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), Number(iso[4] ?? 0), Number(iso[5] ?? 0), iso[4] !== undefined);
  }

  const time = rest.match(/(?:^|\s)(\d{1,2}):(\d{2})\s*([ap])?\.?(?:m\.?)?(?=\s|$)/) ?? rest.match(/(?:^|\s)(\d{1,2})()\s*([ap])\.?m\.?(?=\s|$)/);
  if (time) {
    hour = Number(time[1]);
    minute = Number(time[2] || 0);
    if (time[3]) {
      if (hour < 1 || hour > 12) {
        return null;
      }
      hour = (hour % 12) + (time[3] === 'p' ? 12 : 0);
    }
    hasTime = true;
    rest = rest.replace(time[0], ' ');
  }

  let day: number | undefined;
  let month: number | undefined;
  let year: number | undefined;
  const dotted = rest.match(/(?:^|\s)(\d{1,2})\.(\d{1,2})\.(\d{4})?(?=\s|$)/);
  if (dotted) {
    day = Number(dotted[1]);
    month = Number(dotted[2]) - 1;
    year = dotted[3] ? Number(dotted[3]) : undefined;
    rest = rest.replace(dotted[0], ' ');
  }

  const months = monthNames(language);
  const weekdays = weekdayNames(language);
  for (const word of rest.split(/[\s,]+/).map((part) => part.replace(/\.$/, '')).filter(Boolean)) {
    const number = word.match(/^(\d{1,2})(?:st|nd|rd|th|er|º)?$/);
    if (number && day === undefined) {
      day = Number(number[1]);
    } else if (/^\d{4}$/.test(word) && year === undefined) {
      year = Number(word);
    } else if (months.has(word) && month === undefined) {
      month = months.get(word);
    } else if (!FILLERS.has(word) && !weekdays.has(word)) {
      return null;
    }
  }
  if (day === undefined || month === undefined) {
    return null;
  }
  if (year === undefined) {
    const distance = (candidate: number) => Math.abs(Date.UTC(candidate, month, day) - today.getTime());
    const thisYear = today.getFullYear();
    year = [thisYear, thisYear - 1, thisYear + 1].reduce((best, candidate) => (distance(candidate) < distance(best) ? candidate : best));
  }
  return build(year, month, day, hour, minute, hasTime);
}

function build(year: number, month: number, day: number, hour: number, minute: number, hasTime: boolean): TextDate | null {
  const date = new Date(Date.UTC(year, month, day, hour, minute));
  // 31 February, 25:00
  if (date.getUTCMonth() !== month || date.getUTCDate() !== day || hour > 23 || minute > 59) {
    return null;
  }
  return { wallTime: date.getTime(), hasTime };
}
