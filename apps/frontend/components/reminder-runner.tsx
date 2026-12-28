"use client";

import { useEffect, useMemo } from "react";
import { toast } from "sonner";

import { clearReminderData, useReminderStore } from "@/stores/reminder-store";
import { useReminderSettings } from "@/stores/settings-store";
import { formatDueDate } from "@/utils/can-do-list/due-date-utils";
import { useLanguage } from "@/utils/context/LanguageContext";
import { getStoredCryptKey } from "@/utils/cryptography/encryption";
import {
  allowNotifications,
  markShown,
  notificationState,
  oneTabAtATime,
  showNotification,
  wasShown,
} from "@/utils/reminders/notifications";
import { noticesFor, upcomingReminders, type Reminder } from "@/utils/reminders/reminders";

const CHECK_EVERY = 15_000;
const LOOK_AHEAD = 60 * 60_000;

/** Shows reminders while Plandera is open, on whichever page. */
export function ReminderRunner() {
  const events = useReminderStore((state) => state.events);
  const tasks = useReminderStore((state) => state.tasks);
  const settings = useReminderSettings();
  const { t, dateLocale } = useLanguage();

  // Working them out for every check would be wasteful, so it is done for an hour at a time.
  const upcoming = useMemo(() => {
    let reminders: Reminder[] = [];
    let from = 0;
    return (now: Date) => {
      if (now.getTime() < from || now.getTime() >= from + LOOK_AHEAD) {
        from = now.getTime();
        reminders = upcomingReminders({ events, tasks }, settings, now, new Date(from + LOOK_AHEAD));
      }
      return reminders;
    };
  }, [events, tasks, settings]);

  useEffect(() => {
    const check = async () => {
      if (!getStoredCryptKey()) {
        // Signed out. Clearing re-renders, so only when there is something left.
        if (events.length || tasks.length) clearReminderData();
        return;
      }
      const now = new Date();
      const isDue = (reminder: Reminder) => reminder.at <= now && reminder.until >= now && !wasShown(reminder.key);
      if (!upcoming(now).some(isDue)) return;

      await oneTabAtATime(async () => {
        const due = upcoming(now).filter(isDue);
        // Without the browser's permission they can only appear in the page, so they wait until it is seen.
        if (due.length === 0 || (notificationState() !== "granted" && document.hidden)) return;
        markShown(due, now);

        for (const notice of noticesFor(due, t, (day) => formatDueDate(day, t, dateLocale))) {
          if (await showNotification(notice.title, notice.body, notice.key)) continue;
          toast(notice.title, {
            description: <span className="whitespace-pre-line">{notice.body}</span>,
            duration: Infinity,
            closeButton: true,
            action:
              notificationState() === "default"
                ? { label: t("reminders.allow"), onClick: () => void allowNotifications() }
                : undefined,
          });
        }
      });
    };

    const run = () => void check().catch((error) => console.error("Failed to show reminders:", error));
    run();
    const interval = window.setInterval(run, CHECK_EVERY);
    document.addEventListener("visibilitychange", run);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", run);
    };
  }, [events, tasks, upcoming, t, dateLocale]);

  return null;
}
