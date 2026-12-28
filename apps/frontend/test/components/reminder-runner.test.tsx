import React from 'react';
import { act, render } from '@testing-library/react';

const toast = jest.fn();
let cryptKey: string | null = 'key';
jest.mock('sonner', () => ({ toast: (...args: unknown[]) => toast(...args) }));
jest.mock('@/utils/cryptography/encryption', () => ({ getStoredCryptKey: () => cryptKey }));
jest.mock('@/utils/api/decrypted-backend', () => ({ getDecryptedBackend: jest.fn() }));
const language = { t: (key: string) => key, dateLocale: undefined };
jest.mock('@/utils/context/LanguageContext', () => ({ useLanguage: () => language }));

import { ReminderRunner } from '@/components/reminder-runner';
import { useReminderStore } from '@/stores/reminder-store';
import type { CalendarEvent } from '@/utils/calendar/calendar-types';

const event = (minutesFromNow: number, id = 'e') => {
  const start = Date.now() + minutesFromNow * 60_000;
  return { id, title: 'Dentist', calendar_id: 'c', all_day: false, start_time: new Date(start).toISOString(), end_time: new Date(start + 3_600_000).toISOString() } as CalendarEvent;
};
const pass = (minutes: number) => act(() => jest.advanceTimersByTimeAsync(minutes * 60_000));

const shown: string[] = [];
function permission(state: NotificationPermission) {
  (global as any).Notification = class {
    static permission = state;
    constructor(title: string) {
      shown.push(title);
    }
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 6, 6, 9, 0) });
  localStorage.clear();
  shown.length = 0;
  toast.mockClear();
  cryptKey = 'key';
  permission('granted');
});
afterEach(() => {
  jest.useRealTimers();
  delete (global as any).Notification;
});

it('notifies once, ten minutes before', async () => {
  useReminderStore.setState({ events: [event(90)], tasks: [] });
  const { unmount } = render(<ReminderRunner />);
  await pass(79);
  expect(shown).toEqual([]);
  await pass(2);
  expect(shown).toEqual(['Dentist']);
  await pass(20);
  unmount();
  render(<ReminderRunner />); // Plandera opened again
  await pass(1);
  expect(shown).toEqual(['Dentist']);
  expect(toast).not.toHaveBeenCalled();
});

it('reminds again when the event is moved', async () => {
  useReminderStore.setState({ events: [event(5)], tasks: [] });
  render(<ReminderRunner />);
  await pass(1);
  act(() => useReminderStore.setState({ events: [event(60)] }));
  await pass(55);
  expect(shown).toEqual(['Dentist', 'Dentist']);
});

it('shows it in the page without permission, once the page is seen', async () => {
  permission('default');
  const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  useReminderStore.setState({ events: [event(5)], tasks: [] });
  render(<ReminderRunner />);
  await pass(1);
  expect(toast).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  await pass(1);
  expect(toast).toHaveBeenCalledTimes(1);
  expect(toast.mock.calls[0][1].action.label).toBe('reminders.allow');
  hidden.mockRestore();
});

it('forgets everything after signing out', async () => {
  useReminderStore.setState({ events: [event(5)], tasks: [] });
  cryptKey = null;
  const error = jest.spyOn(console, 'error');
  render(<ReminderRunner />);
  await pass(1);
  expect(shown).toEqual([]);
  expect(useReminderStore.getState().events).toEqual([]);
  expect(error).not.toHaveBeenCalled();
  error.mockRestore();
});
