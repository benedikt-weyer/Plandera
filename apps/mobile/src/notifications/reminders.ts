import { addDays, differenceInCalendarDays, format } from 'date-fns';
import * as Notifications from 'expo-notifications';
import { useEffect, useMemo } from 'react';
import { Platform } from 'react-native';

import { useReminderSettings, useSettingsStore } from '@/stores/settings-store';
import type { CanDoItemDecrypted } from '@/utils/api/types';
import type { CalendarEvent } from '@/utils/calendar/calendar-types';
import { noticesFor, upcomingReminders, type Notice, type Reminder, type ReminderSettings } from '@/utils/reminders/reminders';

import { useData, visibleEvents } from '../data/store';
import { currentTexts, useTexts, type Translate } from '../i18n/language';

/**
 * Reminders are set on the phone itself, like an alarm: they ring with the app
 * closed, and no server knows about them. They are set again whenever
 * something changes, so they always match what the app shows.
 */
const CHANNEL = 'reminders';
const PREFIX = 'reminder:';
const ASKED_KEY = 'asked_for_notifications';
const DAYS_AHEAD = 60;
/** iOS keeps no more than 64 notifications per app; Android allows 500 alarms. */
const MOST = Platform.OS === 'ios' ? 60 : 300;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

async function prepareChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL, {
    name: currentTexts().t('reminders.title'),
    importance: Notifications.AndroidImportance.HIGH,
    // On a locked screen, the phone's own setting decides whether titles show.
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
  });
}

export interface PlannedNotice extends Notice {
  at: Date;
}

/** What to set, soonest first: reminders due at the same moment that belong to whole days share one notice. */
export function plannedNotices(
  data: { events: CalendarEvent[]; tasks: CanDoItemDecrypted[] },
  settings: ReminderSettings,
  now: Date,
  texts: { t: Translate; dayName: (day: Date, seenFrom: Date) => string },
  most = MOST,
): PlannedNotice[] {
  const groups = new Map<number, Reminder[]>();
  for (const reminder of upcomingReminders(data, settings, now, addDays(now, DAYS_AHEAD))) {
    if (reminder.at <= now) continue;
    groups.set(reminder.at.getTime(), [...(groups.get(reminder.at.getTime()) ?? []), reminder]);
  }
  return [...groups]
    .flatMap(([time, reminders]) => {
      const at = new Date(time);
      return noticesFor(reminders, texts.t, (day) => texts.dayName(day, at)).map((notice) => ({ ...notice, at }));
    })
    .slice(0, most);
}

/** "Today", "Tomorrow" or the date, seen from the moment the reminder shows. */
function dayName(day: Date, seenFrom: Date): string {
  const { t, locale } = currentTexts();
  const days = differenceInCalendarDays(day, seenFrom);
  if (days === 0) return t('dueDate.today');
  if (days === 1) return t('dueDate.tomorrow');
  return format(day, 'EEEE, PP', { locale });
}

let running: Promise<void> = Promise.resolve();

function setNotices(notices: PlannedNotice[]): Promise<void> {
  running = running
    .then(async () => {
      const scheduled = await Notifications.getAllScheduledNotificationsAsync();
      const wanted = new Map(notices.map((notice) => [identifierOf(notice), notice]));
      for (const { identifier } of scheduled) {
        if (!identifier.startsWith(PREFIX)) continue;
        if (wanted.has(identifier)) wanted.delete(identifier);
        else await Notifications.cancelScheduledNotificationAsync(identifier);
      }
      for (const [identifier, notice] of wanted) {
        await Notifications.scheduleNotificationAsync({
          identifier,
          content: { title: notice.title, body: notice.body, sound: true, data: { day: notice.at.toISOString() } },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: notice.at, channelId: CHANNEL },
        });
      }
    })
    .catch((error) => console.warn('[reminders] Could not set the reminders', error));
  return running;
}

/** Changes with the text too, so a renamed event is set again. */
const identifierOf = ({ key, title, body }: Notice) => `${PREFIX}${key}|${title}|${body}`;

/** Also takes away those that are already showing: they have entries of the account in them. */
export async function clearReminders(): Promise<void> {
  await setNotices([]);
  await Notifications.dismissAllNotificationsAsync();
}

/** Keeps the phone's reminders in step with the data. Used once, inside the signed-in part. */
export function useReminders(): void {
  const { language } = useTexts();
  const settings = useReminderSettings();
  const settingsLoading = useSettingsStore((state) => state.loading);
  const data = useData();
  const { loaded, tasks } = data;
  const events = useMemo(() => visibleEvents(data), [data.calendars, data.events, data.subscribedEvents]);

  useEffect(() => {
    void prepareChannel().catch(() => {});
  }, [language]);

  useEffect(() => {
    if (!loaded || settingsLoading) return;
    // Several changes often come at once, for example while data is loading.
    const timer = setTimeout(() => {
      const notices = plannedNotices({ events, tasks }, settings, new Date(), { t: currentTexts().t, dayName });
      void setNotices(notices);
      // Ask once, and only when there is something to be reminded of
      if (notices.length > 0 && !localStorage.getItem(ASKED_KEY)) {
        localStorage.setItem(ASKED_KEY, '1');
        void reminderPermission(true).catch(() => {});
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [events, tasks, settings, loaded, settingsLoading, language]);
}

export type ReminderPermission = 'granted' | 'askable' | 'denied';

export async function reminderPermission(ask = false): Promise<ReminderPermission> {
  await prepareChannel(); // Android only asks once there is a channel
  const current = await Notifications.getPermissionsAsync();
  const result = ask && !current.granted && current.canAskAgain ? await Notifications.requestPermissionsAsync() : current;
  if (result.granted) return 'granted';
  return result.canAskAgain ? 'askable' : 'denied';
}

export async function sendTestReminder(): Promise<void> {
  const { t } = currentTexts();
  await Notifications.scheduleNotificationAsync({
    content: { title: t('reminders.testTitle'), body: t('reminders.testBody'), sound: true },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
  });
}

/** Opens the calendar on the day of a reminder that was tapped, also when that started the app. */
export function useOpenedReminder(open: (day: Date) => void): void {
  const response = Notifications.useLastNotificationResponse();
  useEffect(() => {
    const day = response?.notification.request.content.data?.day;
    if (typeof day !== 'string') return;
    open(new Date(day));
    void Notifications.clearLastNotificationResponseAsync();
  }, [response]);
}
