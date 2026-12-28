import type { CanDoItemDecrypted } from '@/utils/api/types';
import type { CalendarEvent } from '@/utils/calendar/calendar-types';
import { DEFAULT_REMINDER_SETTINGS, noticesFor, upcomingReminders, type ReminderSettings } from '@/utils/reminders/reminders';

const at = (day: number, hour = 0, minute = 0, month = 6) => new Date(2026, month, day, hour, minute);

const event = (fields: Partial<CalendarEvent>, start = at(6, 10), end = at(6, 11)) =>
  ({ id: 'e', title: 'Dentist', calendar_id: 'c', all_day: false, start_time: start.toISOString(), end_time: end.toISOString(), ...fields }) as CalendarEvent;
const allDay = (day: number, fields: Partial<CalendarEvent> = {}) => event({ all_day: true, ...fields }, at(day), at(day, 23, 59));
const task = (due: Date, fields: Partial<CanDoItemDecrypted> = {}) =>
  ({ id: 't', content: 'Bins out', completed: false, due_date: due.toISOString(), ...fields }) as CanDoItemDecrypted;

/** Titles and times of the reminders due from 5 July (or `from`) to 20 July. */
const reminders = (
  { events = [], tasks = [] }: { events?: CalendarEvent[]; tasks?: CanDoItemDecrypted[] },
  settings: Partial<ReminderSettings> = {},
  from = at(5),
  to = at(20),
) =>
  upcomingReminders({ events, tasks }, { ...DEFAULT_REMINDER_SETTINGS, ...settings }, from, to).map(
    (reminder) => `${reminder.at.getMonth() + 1}/${reminder.at.getDate()} ${reminder.at.getHours()}:${String(reminder.at.getMinutes()).padStart(2, '0')}`,
  );

describe('reminders of events', () => {
  it('uses the settings, or the choice of the event', () => {
    expect(reminders({ events: [event({})] })).toEqual(['7/6 9:50']);
    expect(reminders({ events: [event({})] }, { beforeEvents: 60 })).toEqual(['7/6 9:00']);
    expect(reminders({ events: [event({ reminder: 0 })] })).toEqual(['7/6 10:00']);
    expect(reminders({ events: [event({ reminder: 'none' })] })).toEqual([]);
    expect(reminders({ events: [event({})] }, { beforeEvents: 'none' })).toEqual([]);
    expect(reminders({ events: [event({ reminder: 5 })] }, { beforeEvents: 'none' })).toEqual(['7/6 9:55']);
    expect(reminders({ events: [event({})] }, { enabled: false })).toEqual([]);
  });

  it('finds an event a week ahead when it is to be reminded of now', () => {
    const early = event({ reminder: 7 * 24 * 60 }, at(13, 10), at(13, 11));
    expect(reminders({ events: [early] }, {}, at(6, 9, 30), at(6, 10, 30))).toEqual(['7/6 10:00']);
  });

  it('reminds of whole-day events at the set time, whole days before', () => {
    expect(reminders({ events: [allDay(8)] })).toEqual(['7/8 9:00']);
    expect(reminders({ events: [allDay(8, { reminder: 24 * 60 })] }, { dayTime: '18:30' })).toEqual(['7/7 18:30']);
  });

  it('is still due shortly after the start, but not later', () => {
    const due = (now: Date) => reminders({ events: [event({})] }, {}, now, now).length;
    expect([at(6, 9, 49), at(6, 9, 50), at(6, 10, 4), at(6, 10, 6)].map(due)).toEqual([0, 1, 1, 0]);
  });

  it('follows a series with its exceptions, and the time change', () => {
    const series = event({
      recurrence_rule: JSON.stringify({ frequency: 'weekly', interval: 1, days_of_week: [1, 3] }),
      recurrence_exception: [at(8, 10).toISOString()],
    });
    expect(reminders({ events: [series] })).toEqual(['7/6 9:50', '7/13 9:50', '7/15 9:50']);
    expect(reminders({ events: [series] }, {}, at(24, 0, 0, 9), at(27, 0, 0, 9))).toEqual(['10/26 9:50']);
  });

  it('repeats events inside a repeating group', () => {
    const group = event({ id: 'g', is_group_event: true, reminder: 'none', recurrence_rule: JSON.stringify({ frequency: 'weekly', interval: 1 }) }, at(6, 8), at(6, 12));
    expect(reminders({ events: [group, event({ parent_group_event_id: 'g' })] })).toEqual(['7/6 9:50', '7/13 9:50']);
  });

  it('leaves out events of completed to-dos', () => {
    const events = [event({ task_id: 't' })];
    expect(reminders({ events, tasks: [task(at(1), { completed: true })] })).toEqual([]);
    expect(reminders({ events, tasks: [task(at(1))] })).toEqual(['7/6 9:50']);
  });
});

describe('reminders of to-dos', () => {
  it('reminds on the due day, or before the due time', () => {
    expect(reminders({ tasks: [task(at(8))] })).toEqual(['7/8 9:00']);
    expect(reminders({ tasks: [task(new Date(Date.UTC(2026, 6, 8, 12)))] }, { beforeEvents: 'none' })).toHaveLength(1);
    expect(reminders({ tasks: [task(at(8, 14))] })).toEqual(['7/8 13:50']);
    expect(reminders({ tasks: [task(at(8), { completed: true })] })).toEqual([]);
    expect(reminders({ tasks: [task(at(8))] }, { tasks: false })).toEqual([]);
  });

  it('catches up later the same day, not the day after', () => {
    expect(reminders({ tasks: [task(at(8))] }, {}, at(8, 20), at(8, 20))).toHaveLength(1);
    expect(reminders({ tasks: [task(at(8))] }, {}, at(9, 8), at(9, 8))).toEqual([]);
  });
});

describe('notices', () => {
  const notices = (events: CalendarEvent[], tasks: CanDoItemDecrypted[]) =>
    noticesFor(
      upcomingReminders({ events, tasks }, DEFAULT_REMINDER_SETTINGS, at(6, 9, 55), at(6, 9, 55)),
      (key, params) => [key, ...Object.values(params ?? {})].join(' '),
      () => 'Today',
    ).map(({ title, body }) => ({ title, body }));

  it('shows the time and place of an event', () => {
    expect(notices([event({ location: 'Main St 1' })], [])).toEqual([{ title: 'Dentist', body: 'Today, 10:00 – 11:00\nMain St 1' }]);
  });

  it('puts everything for the whole day into one', () => {
    const tasks = [1, 2, 3, 4, 5].map((n) => task(at(6), { id: `t${n}`, content: `Task ${n}` }));
    expect(notices([event({}), allDay(6, { id: 'h', title: 'Holiday' })], tasks)).toEqual([
      {
        title: 'reminders.several 6',
        body: ['Holiday (Today)', 'Task 1 (Today)', 'Task 2 (Today)', 'Task 3 (Today)', 'Task 4 (Today)', 'reminders.more 1'].join('\n'),
      },
      { title: 'Dentist', body: 'Today, 10:00 – 11:00' },
    ]);
    expect(notices([], tasks.slice(0, 1))).toEqual([{ title: 'Task 1', body: 'reminders.due Today' }]);
  });
});
