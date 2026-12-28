import { create } from 'zustand';

/** Chromium's event for offering the installation; not part of TypeScript's DOM types. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface InstallState {
  prompt: InstallPromptEvent | null;
  installed: boolean;
}

const useInstallStore = create<InstallState>(() => ({ prompt: null, installed: false }));

// The browser sends this once, soon after the page has loaded, so listen from the start (see AppBootstrap).
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    useInstallStore.setState({ prompt: event as InstallPromptEvent });
  });
  window.addEventListener('appinstalled', () => useInstallStore.setState({ prompt: null, installed: true }));
}

/** Opens the browser's own dialog. An event works only once; the browser sends a new one if it was declined. */
export async function installApp(): Promise<void> {
  const { prompt } = useInstallStore.getState();
  useInstallStore.setState({ prompt: null });
  await prompt?.prompt();
}

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

/** iPads report themselves as Macs, but Macs have no touch screen. */
const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** How this browser installs the app: with a button, by hand in a menu, or not at all (null, also once installed). */
export function useInstallWay(): 'button' | 'ios' | 'android' | null {
  const { prompt, installed } = useInstallStore();
  if (installed || isStandalone()) return null;
  if (prompt) return 'button';
  if (isIos()) return 'ios';
  return /Android/.test(navigator.userAgent) ? 'android' : null;
}
