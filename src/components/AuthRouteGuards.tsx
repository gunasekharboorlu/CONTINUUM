import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { getApplicationStorageId } from '../services/localPersistenceService';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { useApplicationStore } from '../stores/useApplicationStore';

export function PortalAuthLoading() {
  return (
    <div className="min-h-screen surface-canvas flex flex-col items-center justify-center px-4">
      <div className="surface-paper rounded-xl px-8 py-7 flex flex-col items-center max-w-xs w-full">
        <div className="flex items-center gap-2.5 mb-5">
          <span className="surface-folder w-8 h-8 rounded-md text-white flex items-center justify-center font-display text-sm font-bold tracking-tight">
            C
          </span>
          <span className="font-display text-lg font-bold tracking-tight text-[#111113]">
            CONTINUUM
          </span>
        </div>
        <div
          className="track-recessed w-full h-2 rounded-full overflow-hidden p-[1px]"
          role="progressbar"
          aria-label="Loading your application session"
        >
          <div className="track-fill-black h-full w-1/2 rounded-full animate-pulse" />
        </div>
        <p className="mt-3 text-xs text-[#59595E]">Preparing your application portal...</p>
      </div>
    </div>
  );
}

/**
 * Protects authenticated portal routes (/app, /settings, /devices, /conflicts).
 * Waits for session initialization and strictly verifies that the hydrated application record
 * belongs to the authenticated user before rendering any protected view.
 * When Supabase is not configured, preserves local-first fallback access.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const isAuthInitialized = useApplicationStore((s) => s.isAuthInitialized);
  const isHydrated = useApplicationStore((s) => s.isHydrated);
  const isHydrating = useApplicationStore((s) => s.isHydrating);
  const authUser = useApplicationStore((s) => s.authUser);
  const record = useApplicationStore((s) => s.record);

  if (!isAuthInitialized) {
    return <PortalAuthLoading />;
  }

  if (isSupabaseConfigured && !authUser) {
    return <Navigate to="/" replace />;
  }

  if (!isHydrated || isHydrating || !record) {
    return <PortalAuthLoading />;
  }

  // Strict ownership gate: never render a protected view unless the loaded record belongs to authUser
  if (
    authUser &&
    (record.userId !== authUser.id || record.id !== getApplicationStorageId(authUser.id))
  ) {
    return <PortalAuthLoading />;
  }

  return <>{children}</>;
}

/**
 * Redirects already-authenticated users visiting /, /login, or /register
 * straight to My Application (/app).
 * Only blocks on initial auth bootstrap (`!isAuthInitialized`), never during active
 * login/register form submission (`isHydrating`), so form error states are never lost.
 */
export function RedirectIfAuthenticated({ children }: { children: ReactNode }) {
  const isAuthInitialized = useApplicationStore((s) => s.isAuthInitialized);
  const authUser = useApplicationStore((s) => s.authUser);

  if (!isAuthInitialized) {
    return <PortalAuthLoading />;
  }

  if (authUser) {
    return <Navigate to="/app" replace />;
  }

  return <>{children}</>;
}

/**
 * Fallback route handler: authenticated users land on /app, signed-out visitors land on /.
 */
export function CatchAllRedirect() {
  const isAuthInitialized = useApplicationStore((s) => s.isAuthInitialized);
  const authUser = useApplicationStore((s) => s.authUser);

  if (!isAuthInitialized) {
    return <PortalAuthLoading />;
  }

  if (authUser || !isSupabaseConfigured) {
    return <Navigate to="/app" replace />;
  }

  return <Navigate to="/" replace />;
}
