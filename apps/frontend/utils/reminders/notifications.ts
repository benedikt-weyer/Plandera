/** The browser's own notifications, and which reminders this device has already shown. */

export type NotificationState = NotificationPermission | 'unsupported';

export const notificationState = (): NotificationState =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;

/** Asks the user. Browsers only allow this as the answer to a click. */
export async function allowNotifications(): Promise<NotificationState> {
  if (notificationState() === 'default') await Notification.requestPermission();
  return notificationState();
}

/** Whether the browser took it. */
export async function showNotification(title: string, body: string, tag: string): Promise<boolean> {
  if (notificationState() !== 'granted') return false;
  const options = { body, tag, icon: '/icon.png', badge: '/icon-badge-96x96.png' };
  try {
    // Phones only allow notifications through the service worker (its click handler is in public/sw.js).
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration?.active) {
      await registration.showNotification(title, options);
    } else {
      const notification = new Notification(title, options);
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    }
    return true;
  } catch (error) {
    console.warn('Notification not shown:', error);
    return false;
  }
}

const SHOWN = 'plandera-reminders-shown';

const readShown = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(SHOWN) ?? '{}');
  } catch {
    return {};
  }
};

export const wasShown = (key: string) => key in readShown();

/** Remembers them until they could no longer be due. */
export function markShown(reminders: { key: string; until: Date }[], now: Date) {
  const kept = Object.entries(readShown()).filter(([, until]) => until >= now.getTime());
  const added = reminders.map(({ key, until }) => [key, until.getTime()]);
  localStorage.setItem(SHOWN, JSON.stringify(Object.fromEntries([...kept, ...added])));
}

/** Only one open tab at a time, so that two tabs don't both show the same reminder. */
export const oneTabAtATime = (run: () => Promise<void>): Promise<void> =>
  navigator.locks ? navigator.locks.request('plandera-reminders', run) : run();
