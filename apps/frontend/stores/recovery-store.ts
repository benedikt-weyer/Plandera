import { create } from 'zustand';

import { getBackend } from '@/utils/api/backend-interface';
import type { RecoveryStatus } from '@/utils/api/types';

interface RecoveryState {
  /** The account's recovery phrase: null without one, undefined while not known (signed out, offline, ...). */
  status: RecoveryStatus | null | undefined;
  load: () => Promise<void>;
  clear: () => void;
}

export const useRecoveryStore = create<RecoveryState>((set) => ({
  status: undefined,
  load: async () => {
    try {
      const { data } = await getBackend().auth.getSession();
      // Only the owner has a recovery phrase, not the account's API users.
      if (data.session?.currentPrincipal.kind !== 'user') {
        set({ status: undefined });
        return;
      }
      set({ status: await getBackend().auth.getRecoveryStatus?.() });
    } catch {
      set({ status: undefined });
    }
  },
  clear: () => set({ status: undefined }),
}));
