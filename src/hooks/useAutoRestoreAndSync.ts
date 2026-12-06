import { useEffect, useRef } from 'react';
import { getSupabaseClient } from '../services/supabaseClient';
import { useApplicationStore } from '../stores/useApplicationStore';
import type { AuthUser } from '../types/application';

/**
 * Coordinates silent portal initialization, browser online/offline listeners,
 * safe pagehide/visibilitychange state flushing, and periodic background sync retries.
 */
export function useAutoRestoreAndSync(): void {
  const initializePortal = useApplicationStore((s) => s.initializePortal);
  const setOnlineStatus = useApplicationStore((s) => s.setOnlineStatus);
  const flushPendingCapture = useApplicationStore((s) => s.flushPendingCapture);
  const triggerBackgroundSync = useApplicationStore((s) => s.triggerBackgroundSync);

  const hasBootstrapped = useRef(false);

  useEffect(() => {
    if (!hasBootstrapped.current) {
      hasBootstrapped.current = true;
      void initializePortal();
    }
  }, [initializePortal]);

  useEffect(() => {
    const handleOnline = () => setOnlineStatus(true);
    const handleOffline = () => setOnlineStatus(false);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushPendingCapture();
      } else if (document.visibilityState === 'visible') {
        void triggerBackgroundSync();
      }
    };

    const handlePageHide = () => {
      void flushPendingCapture();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    const retryInterval = window.setInterval(() => {
      const state = useApplicationStore.getState();
      if (!state.isOnline || !state.authUser || state.isDeviceRevoked) {
        return;
      }
      if (
        state.record?.hasUnsyncedChanges ||
        state.syncDetail === 'error' ||
        state.needsCloudRecovery
      ) {
        void state.triggerBackgroundSync();
      } else if (state.deviceError && !state.isLoadingDevices) {
        void state.refreshDevices();
      }
    }, 20_000);

    // Listen to Supabase auth changes if configured
    const supabase = getSupabaseClient();
    const authSub = supabase?.auth.onAuthStateChange((event, session) => {
      const mappedUser: AuthUser | null = session?.user?.id
        ? {
            id: session.user.id,
            email: session.user.email ?? '',
            fullName: (session.user.user_metadata?.full_name as string | undefined) ?? undefined,
          }
        : null;

      // Never re-hydrate / unmount editable form on routine background TOKEN_REFRESHED
      if (
        event === 'SIGNED_OUT' ||
        event === 'SIGNED_IN' ||
        event === 'INITIAL_SESSION' ||
        event === 'USER_UPDATED'
      ) {
        void useApplicationStore
          .getState()
          .handleAuthStateChange(event, mappedUser?.id ?? null, mappedUser);
      } else if (event === 'TOKEN_REFRESHED' && mappedUser?.id) {
        const state = useApplicationStore.getState();
        if (
          state.isOnline &&
          state.authUser?.id === mappedUser.id &&
          !state.isDeviceRevoked &&
          (state.record?.hasUnsyncedChanges ||
            state.syncDetail === 'error' ||
            state.needsCloudRecovery ||
            Boolean(state.deviceError))
        ) {
          void state.triggerBackgroundSync({ ignoreBackoff: true });
        }
      }
    });

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.clearInterval(retryInterval);
      authSub?.data.subscription.unsubscribe();
    };
  }, [setOnlineStatus, flushPendingCapture, triggerBackgroundSync]);
}
