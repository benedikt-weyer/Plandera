import { CalendarEventsService } from "@/services/calendar-events/calendar-events-service";
import type { DecryptedBackendInterface } from "@/utils/api/decrypted-backend-interface";
import { filterEventsForRange } from "@/utils/calendar/calendar";
import type { CalendarEvent } from "@/utils/calendar/calendar-types";

/** Monday, Wednesday and Friday from 6 July 2026, 9:00, without Friday the 10th. */
const series = {
  id: "s",
  title: "Series",
  start_time: new Date(2026, 6, 6, 9).toISOString(),
  end_time: new Date(2026, 6, 6, 10).toISOString(),
  all_day: false,
  calendar_id: "c",
  recurrence_rule: JSON.stringify({ frequency: "weekly", interval: 1, days_of_week: [1, 3, 5], end_date: new Date(2026, 6, 24, 23, 59).toISOString() }),
  recurrence_exception: [new Date(2026, 6, 10, 9).toISOString()],
} as CalendarEvent;

function setup() {
  const stored = new Map<string, any>([["s", { ...series }]]);
  let next = 0;
  const calendarEvents = {
    create: async (request: object) => {
      const row = { id: `new${(next += 1)}`, ...request };
      stored.set(row.id, row);
      return { data: row, error: null };
    },
    update: async (request: { id: string }) => {
      stored.set(request.id, { ...stored.get(request.id), ...request });
      return { data: stored.get(request.id), error: null };
    },
    delete: async (id: string) => ({ error: stored.delete(id) ? null : "Not found" }),
  };
  return { stored, service: new CalendarEventsService({ calendarEvents } as unknown as DecryptedBackendInterface) };
}

/** Days (and hours, if not 9) shown in July. */
const july = (events: Iterable<CalendarEvent>) =>
  filterEventsForRange([...events], new Date(2026, 6, 1), new Date(2026, 6, 31, 23, 59))
    .map(({ start_time }) => new Date(start_time))
    .sort((a, b) => a.getTime() - b.getTime())
    .map((date) => (date.getHours() === 9 ? `${date.getDate()}` : `${date.getDate()} ${date.getHours()}:00`));

const occurrence = (day: number) =>
  ({ ...series, id: `s-recurrence-2026-07-${String(day).padStart(2, "0")}`, start_time: new Date(2026, 6, day, 9).toISOString(), end_time: new Date(2026, 6, day, 10).toISOString() }) as CalendarEvent;

describe("changing a series on several weekdays", () => {
  /** What is stored and what the screen shows must agree. */
  const check = (stored: Map<string, any>, result: { success: boolean; updatedEvents?: CalendarEvent[] }, days: string[]) => {
    expect(result.success).toBe(true);
    expect(july(stored.values())).toEqual(days);
    expect(july(result.updatedEvents!)).toEqual(days);
  };

  it("starts as expected", () => {
    expect(july([series])).toEqual(["6", "8", "13", "15", "17", "20", "22", "24"]);
  });

  it("deletes one date and keeps all others", async () => {
    const { stored, service } = setup();
    check(stored, await service.deleteThisOccurrence(occurrence(15), [{ ...series }]), ["6", "8", "13", "17", "20", "22", "24"]);
  });

  it("deletes the first and the last date", async () => {
    const first = setup();
    check(first.stored, await first.service.deleteThisOccurrence({ ...series }, [{ ...series }]), ["8", "13", "15", "17", "20", "22", "24"]);
    const last = setup();
    check(last.stored, await last.service.deleteThisOccurrence(occurrence(24), [{ ...series }]), ["6", "8", "13", "15", "17", "20", "22"]);
  });

  it("deletes a date and all after it", async () => {
    const { stored, service } = setup();
    check(stored, await service.deleteThisAndFuture(occurrence(17), [{ ...series }]), ["6", "8", "13", "15"]);
  });

  it("moves one date", async () => {
    const { stored, service } = setup();
    const moved = { start_time: new Date(2026, 6, 15, 14).toISOString(), end_time: new Date(2026, 6, 15, 15).toISOString() };
    check(stored, await service.modifyThisOccurrence(occurrence(15), moved, [{ ...series }]), ["6", "8", "13", "15 14:00", "17", "20", "22", "24"]);
  });

  it("changes the first date without leaving a copy of the old series", async () => {
    const { stored, service } = setup();
    const moved = { start_time: new Date(2026, 6, 6, 14).toISOString(), end_time: new Date(2026, 6, 6, 15).toISOString() };
    check(stored, await service.modifyThisOccurrence({ ...series }, moved, [{ ...series }]), ["6 14:00", "8", "13", "15", "17", "20", "22", "24"]);
  });

  it("moves a date and all after it by a day", async () => {
    const { stored, service } = setup();
    const moved = { start_time: new Date(2026, 6, 16, 9).toISOString(), end_time: new Date(2026, 6, 16, 10).toISOString() };
    check(stored, await service.modifyThisAndFuture(occurrence(15), moved, [{ ...series }]), ["6", "8", "13", "16", "18", "21", "23", "25"]);
  });

  it("moves the whole series by a day, with its left-out date", async () => {
    const { stored, service } = setup();
    const moved = { start_time: new Date(2026, 6, 16, 9).toISOString(), end_time: new Date(2026, 6, 16, 10).toISOString() };
    check(stored, await service.modifyAllInSeries(occurrence(15), moved, [{ ...series }]), ["7", "9", "14", "16", "18", "21", "23", "25"]);
  });

  it("accepts the clicked date as text, as the calendar passes it", async () => {
    const clicked = { ...series, clickedOccurrenceDate: occurrence(15).start_time } as CalendarEvent;
    const one = setup();
    check(one.stored, await one.service.deleteThisOccurrence(clicked, [{ ...series }]), ["6", "8", "13", "17", "20", "22", "24"]);
    const rest = setup();
    check(rest.stored, await rest.service.deleteThisAndFuture(clicked, [{ ...series }]), ["6", "8", "13"]);
  });

  it("keeps the reminder on every part, and changes it where asked", async () => {
    const withReminder = { ...series, reminder: 30 } as CalendarEvent;
    const reminders = async (change: (service: CalendarEventsService) => Promise<{ updatedEvents?: CalendarEvent[] }>) => {
      const { stored, service } = setup();
      stored.set("s", { ...withReminder });
      const { updatedEvents } = await change(service);
      const listed = (events: Iterable<CalendarEvent>) => [...events].map((event) => event.reminder);
      expect(listed(updatedEvents!)).toEqual(listed(stored.values()).length ? expect.arrayContaining(listed(stored.values())) : []);
      return listed(stored.values());
    };
    const events = [withReminder];
    expect(await reminders((service) => service.deleteThisOccurrence(occurrence(15), events))).toEqual([30, 30]);
    expect(await reminders((service) => service.modifyThisOccurrence(occurrence(15), { reminder: "none" }, events))).toEqual([30, 30, "none"]);
    expect(await reminders((service) => service.modifyThisAndFuture(occurrence(15), { reminder: null }, events))).toEqual([30, undefined]);
    expect(await reminders((service) => service.modifyThisAndFuture(occurrence(15), {}, events))).toEqual([30, 30]);
    expect(await reminders((service) => service.modifyAllInSeries(occurrence(15), { reminder: 5 }, events))).toEqual([5]);
  });
});
