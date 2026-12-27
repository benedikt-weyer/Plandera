import { filterEventsForRange } from "@/utils/calendar/calendar";
import { parseICSData, parseIcs } from "@/utils/calendar/ics-parser";
import { getRecurrencePattern } from "@/utils/calendar/eventDataProcessing";

const file = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n");
const event = (...lines: string[]) =>
  file("BEGIN:VEVENT", "UID:a@test", "SUMMARY:Test", ...lines, "END:VEVENT");

/** Local "yyyy-MM-dd HH:mm" of all shown dates between two days. */
const shown = (ics: string, from: string, to: string) =>
  filterEventsForRange(
    parseICSData(ics, "cal"),
    new Date(`${from}T00:00:00`),
    new Date(`${to}T23:59:59`),
  )
    .map(({ start_time }) => {
      const d = new Date(start_time);
      const two = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
    })
    .sort();

describe("parseIcs", () => {
  it("applies the time zone of an event", () => {
    const [summer, winter] = ["20260710T100000", "20260110T100000"].map(
      (time) => parseIcs(event(`DTSTART;TZID=America/New_York:${time}`, "DURATION:PT1H")).events[0],
    );
    expect(summer.start.toISOString()).toBe("2026-07-10T14:00:00.000Z");
    expect(summer.end.toISOString()).toBe("2026-07-10T15:00:00.000Z");
    expect(winter.start.toISOString()).toBe("2026-01-10T15:00:00.000Z");
  });

  it("uses the zone a file describes itself when the name is unknown", () => {
    const zone = [
      "BEGIN:VTIMEZONE", "TZID:My Own Zone",
      "BEGIN:STANDARD", "DTSTART:16010101T030000", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100",
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10", "END:STANDARD",
      "BEGIN:DAYLIGHT", "DTSTART:16010101T020000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200",
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3", "END:DAYLIGHT",
      "END:VTIMEZONE",
    ];
    const at = (time: string) =>
      parseIcs(file(...zone, "BEGIN:VEVENT", "UID:z", "SUMMARY:Z", `DTSTART;TZID=My Own Zone:${time}`, "END:VEVENT"));
    expect(at("20260710T100000").events[0].start.toISOString()).toBe("2026-07-10T08:00:00.000Z");
    expect(at("20261210T100000").events[0].start.toISOString()).toBe("2026-12-10T09:00:00.000Z");
    expect(at("20261210T100000").issues).toEqual([]);
  });

  it("reports a zone nobody knows and takes the time as local", () => {
    const { events, issues } = parseIcs(event("DTSTART;TZID=Nowhere:20260710T100000"));
    expect(events[0].start).toEqual(new Date(2026, 6, 10, 10));
    expect(issues).toEqual([{ kind: "unknownZone", title: "Test" }]);
  });

  it("joins folded lines and undoes escapes", () => {
    const [parsed] = parseIcs(
      file("BEGIN:VEVENT", "UID:f", "SUMMARY:A long ti", " tle\\, with a comma", "DESCRIPTION:one\\ntwo\\; C:\\\\new",
        "DTSTART:20260710T100000Z", "END:VEVENT"),
    ).events;
    expect(parsed.title).toBe("A long title, with a comma");
    expect(parsed.description).toBe("one\ntwo; C:\\new");
  });

  it("reads parameters in quotes and ignores alarms inside an event", () => {
    const [parsed] = parseIcs(
      event('DTSTART;TZID="Europe/Berlin":20260710T100000', 'ATTENDEE;CN="Doe: Jane; Dr.":mailto:x@example.com',
        "BEGIN:VALARM", "DESCRIPTION:Reminder", "TRIGGER:-PT15M", "END:VALARM", "DESCRIPTION:Real"),
    ).events;
    expect(parsed.start.toISOString()).toBe("2026-07-10T08:00:00.000Z");
    expect(parsed.description).toBe("Real");
  });

  it("keeps events without an end, and whole days", () => {
    const [timed] = parseIcs(event("DTSTART:20260710T100000Z")).events;
    expect(timed.end.getTime() - timed.start.getTime()).toBe(30 * 60_000);

    const [oneDay] = parseIcs(event("DTSTART;VALUE=DATE:20260710")).events;
    expect(oneDay).toMatchObject({ allDay: true, start: new Date(2026, 6, 10), end: new Date(2026, 6, 10, 23, 59, 59, 999) });

    // Over a clock change in many zones: still exactly three days.
    const [threeDays] = parseIcs(event("DTSTART;VALUE=DATE:20260328", "DTEND;VALUE=DATE:20260331")).events;
    expect(threeDays.end).toEqual(new Date(2026, 2, 30, 23, 59, 59, 999));
  });

  it("leaves out cancelled events and reports unreadable ones", () => {
    const { events, issues } = parseIcs(
      file("BEGIN:VEVENT", "UID:c", "SUMMARY:Off", "STATUS:CANCELLED", "DTSTART:20260710T100000Z", "END:VEVENT",
        "BEGIN:VEVENT", "UID:b", "SUMMARY:Broken", "DTSTART:soon", "END:VEVENT"),
    );
    expect(events).toEqual([]);
    expect(issues).toEqual([{ kind: "unreadable", title: "Broken" }]);
  });

  it("reads to-dos", () => {
    const { todos } = parseIcs(
      file("X-WR-CALNAME:Home", "BEGIN:VTODO", "UID:t1", "SUMMARY:Paint", "DUE;VALUE=DATE:20260710", "PRIORITY:1",
        "CATEGORIES:house,do\\, it", "END:VTODO",
        "BEGIN:VTODO", "UID:t2", "RELATED-TO:t1", "SUMMARY:Buy paint", "STATUS:COMPLETED", "END:VTODO"),
    );
    expect(todos).toEqual([
      expect.objectContaining({ uid: "t1", title: "Paint", due: new Date(2026, 6, 10), impact: 9, tags: ["house", "do, it"], completed: false }),
      expect.objectContaining({ uid: "t2", parentUid: "t1", completed: true }),
    ]);
  });
});

describe("repeating events of a calendar file", () => {
  it("shows every weekday of a weekly series", () => {
    expect(shown(event("DTSTART:20260706T090000", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"), "2026-07-13", "2026-07-19")).toEqual([
      "2026-07-13 09:00", "2026-07-15 09:00", "2026-07-17 09:00",
    ]);
  });

  it("ends after the given number of times", () => {
    expect(shown(event("DTSTART:20260706T090000", "RRULE:FREQ=DAILY;COUNT=3"), "2026-07-01", "2026-07-31")).toEqual([
      "2026-07-06 09:00", "2026-07-07 09:00", "2026-07-08 09:00",
    ]);
  });

  it("finds the second Monday and the last Friday of a month", () => {
    expect(shown(event("DTSTART:20260713T090000", "RRULE:FREQ=MONTHLY;BYDAY=2MO"), "2026-07-01", "2026-09-30")).toEqual([
      "2026-07-13 09:00", "2026-08-10 09:00", "2026-09-14 09:00",
    ]);
    expect(shown(event("DTSTART:20260731T090000", "RRULE:FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1"), "2026-08-01", "2026-09-30")).toEqual([
      "2026-08-28 09:00", "2026-09-25 09:00",
    ]);
  });

  it("skips months without the 31st and does not drift", () => {
    expect(shown(event("DTSTART:20260131T090000", "RRULE:FREQ=MONTHLY"), "2026-02-01", "2026-05-31")).toEqual([
      "2026-03-31 09:00", "2026-05-31 09:00",
    ]);
  });

  it("keeps showing a daily series after many years", () => {
    expect(shown(event("DTSTART:20100101T090000", "RRULE:FREQ=DAILY"), "2026-07-10", "2026-07-10")).toEqual(["2026-07-10 09:00"]);
  });

  it("leaves out removed dates and moves moved ones", () => {
    const ics = file(
      "BEGIN:VEVENT", "UID:s", "SUMMARY:Series", "DTSTART:20260706T090000", "DTEND:20260706T100000",
      "RRULE:FREQ=DAILY;COUNT=5", "EXDATE:20260707T090000", "END:VEVENT",
      "BEGIN:VEVENT", "UID:s", "SUMMARY:Series", "RECURRENCE-ID:20260708T090000", "DTSTART:20260708T150000", "DTEND:20260708T160000", "END:VEVENT",
      "BEGIN:VEVENT", "UID:s", "SUMMARY:Series", "RECURRENCE-ID:20260709T090000", "DTSTART:20260709T090000", "STATUS:CANCELLED", "END:VEVENT",
    );
    expect(shown(ics, "2026-07-01", "2026-07-31")).toEqual(["2026-07-06 09:00", "2026-07-08 15:00", "2026-07-10 09:00"]);
    expect(new Set(parseICSData(ics, "cal").map(({ id }) => id)).size).toBe(2);
  });

  it("can leave out the first date of a series", () => {
    expect(shown(event("DTSTART:20260706T090000", "RRULE:FREQ=DAILY;COUNT=2", "EXDATE:20260706T090000"), "2026-07-01", "2026-07-31")).toEqual([
      "2026-07-07 09:00",
    ]);
  });

  it("takes only the first date of a rule it cannot follow, and says so", () => {
    const { events, issues } = parseIcs(event("DTSTART:20260706T090000", "RRULE:FREQ=HOURLY"));
    expect(events[0].recurrenceRule).toBeUndefined();
    expect(issues).toEqual([{ kind: "repeatUnsupported", title: "Test" }]);
  });
});

describe("rules stored before", () => {
  it("still reads both forms", () => {
    const base = { start_time: new Date(2026, 6, 6, 9).toISOString() };
    expect(getRecurrencePattern({ ...base, recurrence_rule: "FREQ=WEEKLY;INTERVAL=2" } as never)).toMatchObject({ frequency: "weekly", interval: 2 });
    expect(
      getRecurrencePattern({ ...base, recurrence_rule: '{"frequency":"weekly","interval":1,"end_date":"2026-08-01T00:00:00.000Z"}' } as never),
    ).toMatchObject({ frequency: "weekly", interval: 1, endDate: new Date("2026-08-01T00:00:00.000Z") });
  });
});
