import { useEffect } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';

import type { AuthSession } from '@/utils/api/types';
import { getStoredCryptKey } from '@/utils/cryptography/encryption';

import { clearReminders } from '../notifications/reminders';
import { backend } from '../platform/backend';
import { closeData, openData, resumeData } from './store';

export function storedSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem('auth_session');
    return raw && localStorage.getItem('auth_token') && getStoredCryptKey() ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

interface SessionState {
  email: string | null;
  /**
   * Set right after signing up or recovering the account: the app then offers a
   * recovery phrase first, for which it needs the password once more.
   */
  phraseOffer: { password: string; recovered: boolean } | null;
}

export const useSession = create<SessionState>(() => ({
  email: storedSession()?.user.email ?? null,
  phraseOffer: null,
}));

export const offerPhrase = (phraseOffer: SessionState['phraseOffer']) => useSession.setState({ phraseOffer });

/** Keeps the session, the data and the reminders in step. Used once, at the root. */
export function useSessionLifecycle(): void {
  const isSignedIn = useSession((state) => state.email !== null);

  useEffect(() => {
    const { data } = backend.auth.onAuthStateChange(() => {
      useSession.setState({ email: storedSession()?.user.email ?? null });
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!isSignedIn) return;
    void openData();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') resumeData();
    });
    return () => {
      subscription.remove();
      closeData();
      void clearReminders();
    };
  }, [isSignedIn]);
}
