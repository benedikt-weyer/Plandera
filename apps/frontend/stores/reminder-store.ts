import { create } from 'zustand';
import type { CanDoItemDecrypted } from '@/utils/api/types';
import type { CalendarEvent } from '@/utils/calendar/calendar-types';

interface ReminderState {
  events: CalendarEvent[];
  tasks: CanDoItemDecrypted[];
  setData: (data: { events: CalendarEvent[]; tasks: CanDoItemDecrypted[] }) => void;
}

/** What the main page loaded, kept so that reminders go on while another page is open. */
export const useReminderStore = create<ReminderState>((set) => ({
  events: [],
  tasks: [],
  setData: (data) => set(data),
}));

export const clearReminderData = () => useReminderStore.setState({ events: [], tasks: [] });
