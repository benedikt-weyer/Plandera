import { describe, expect, it } from 'vitest';

import type { CalendarEvent } from '@/utils/calendar/calendar-types';

import { dayFromKey, eventsOfDay, isWholeDayOn, minutesOnDay } from '../src/data/days';

const event = (id: string, start: string, end: string, more: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id,
    title: id,
    calendar_id: 'calendar',
    start_time: new Date(start).toISOString(),
    end_time: new Date(end).toISOString(),
    all_day: false,
    is_group_event: false,
    created_at: '',
    updated_at: '',
    ...more,
  }) as CalendarEvent;
const ids = (events: CalendarEvent[], day: string) => eventsOfDay(events, dayFromKey(day)).map(({ id }) => id);

describe('the events of a day', () => {
  it('leaves out what ends at midnight, and shows what goes on over it', () => {
    const events = [event('evening', '2027-01-04T22:00', '2027-01-05T00:00'), event('night', '2027-01-04T22:00', '2027-01-05T06:00')];
    expect(ids(events, '2027-01-04')).toEqual(['evening', 'night']);
    expect(ids(events, '2027-01-05')).toEqual(['night']);
    expect(minutesOnDay(events[1], dayFromKey('2027-01-04'))).toEqual({ from: 22 * 60, to: 24 * 60 });
    expect(minutesOnDay(events[1], dayFromKey('2027-01-05'))).toEqual({ from: 0, to: 6 * 60 });
  });

  it('puts whole days first, and knows days that are covered completely', () => {
    const trip = event('trip', '2027-01-04T10:00', '2027-01-06T18:00');
    const holiday = event('holiday', '2027-01-05T00:00', '2027-01-05T23:59:59', { all_day: true });
    const early = event('early', '2027-01-05T06:00', '2027-01-05T07:00');
    expect(ids([early, trip, holiday], '2027-01-05')[0]).toBe('holiday');
    expect([trip, holiday, early].map((item) => isWholeDayOn(item, dayFromKey('2027-01-05')))).toEqual([true, true, false]);
    expect(isWholeDayOn(trip, dayFromKey('2027-01-04'))).toBe(false);
  });
});
