import { describe, expect, it, vi } from 'vitest';

import type { CanDoItemDecrypted } from '@/utils/api/types';
import type { CalendarEvent } from '@/utils/calendar/calendar-types';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-notifications', () => ({ setNotificationHandler: () => {} }));
vi.mock('../src/data/store', () => ({ useData: () => ({}), visibleEvents: () => [] }));
vi.mock('../src/i18n/language', () => ({ currentTexts: () => ({}), useTexts: () => ({}) }));
vi.mock('@/stores/settings-store', () => ({ useReminderSettings: () => ({}), useSettingsStore: () => false }));

const { plannedNotices } = await import('../src/notifications/reminders');

const settings = { enabled: true, beforeEvents: 10, tasks: true, dayTime: '09:00' };
const texts = { t: (key: string) => key, dayName: (day: Date) => day.toDateString() };
const event = (id: string, start: string, more: Partial<CalendarEvent> = {}) =>
  ({ id, title: id, calendar_id: 'c', start_time: new Date(start).toISOString(), end_time: new Date(new Date(start).getTime() + 3_600_000).toISOString(), all_day: false, ...more }) as CalendarEvent;
const task = (id: string, due: string) => ({ id, content: id, completed: false, due_date: new Date(due).toISOString() }) as CanDoItemDecrypted;
const now = new Date('2027-01-04T12:00');

describe('the reminders set on the phone', () => {
  it('sets one 10 minutes before each event, soonest first, and none for the past', () => {
    const events = [event('later', '2027-01-05T15:00'), event('soon', '2027-01-04T14:00'), event('gone', '2027-01-04T12:05')];
    const notices = plannedNotices({ events, tasks: [] }, settings, now, texts);
    expect(notices.map(({ at }) => at.toString())).toEqual([new Date('2027-01-04T13:50').toString(), new Date('2027-01-05T14:50').toString()]);
    expect(notices[0].title).toContain('soon');
  });

  it('puts the to-dos of a day into one notice', () => {
    const notices = plannedNotices({ events: [], tasks: [task('a', '2027-01-06T00:00'), task('b', '2027-01-06T00:00')] }, settings, now, texts);
    expect(notices).toHaveLength(1);
    expect(notices[0].at).toEqual(new Date('2027-01-06T09:00'));
  });

  it('sets no more than the phone can hold, and none when switched off', () => {
    const events = Array.from({ length: 30 }, (_, index) => event(`e${index}`, `2027-01-05T${String(index % 24).padStart(2, '0')}:00`));
    expect(plannedNotices({ events, tasks: [] }, settings, now, texts, 5).length).toBeLessThanOrEqual(5);
    expect(plannedNotices({ events, tasks: [] }, { ...settings, enabled: false }, now, texts)).toEqual([]);
  });
});
