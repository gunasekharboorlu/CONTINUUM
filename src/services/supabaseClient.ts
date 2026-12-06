import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { CloudErrorKind } from '../types/application';

const rawUrl = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
const rawPublishableKey =
  (import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() ?? '';

function normalizeSupabaseUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    // Strip accidental endpoint paths such as /rest/v1/ or /auth/v1/ so the SDK builds valid URLs
    return parsed.origin;
  } catch {
    return null;
  }
}

function isSafePublishableKey(value: string): boolean {
  if (value.length <= 20) return false;
  // Never allow a Supabase secret key in browser client code
  if (value.startsWith('sb_secret_')) return false;
  return true;
}

const normalizedUrl = normalizeSupabaseUrl(rawUrl);

export const isSupabaseConfigured: boolean =
  normalizedUrl !== null && isSafePublishableKey(rawPublishableKey);

let clientInstance: SupabaseClient | null = null;
let refreshInFlightPromise: Promise<{
  ok: boolean;
  userId?: string;
  error?: string;
  errorKind?: CloudErrorKind;
}> | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured || !normalizedUrl) {
    return null;
  }
  if (!clientInstance) {
    clientInstance = createClient(normalizedUrl, rawPublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return clientInstance;
}

export class CloudOperationError extends Error {
  readonly kind: CloudErrorKind;
  readonly code?: string;

  constructor(message: string, kind: CloudErrorKind, code?: string) {
    super(message);
    this.name = 'CloudOperationError';
    this.kind = kind;
    this.code = code;
  }
}

/**
 * Wraps an asynchronous Supabase network or auth call with a strict timeout
 * so stalled requests can never leave the UI in an indefinite loading state.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage = 'Request timed out. Please check your connection and try again.'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new CloudOperationError(timeoutMessage, 'network'));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

export function classifySupabaseError(err: unknown): CloudErrorKind {
  if (err instanceof CloudOperationError) {
    return err.kind;
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'network';
  }

  if (!err || typeof err !== 'object') {
    if (typeof err === 'string') {
      const lower = err.toLowerCase();
      if (lower.includes('permission denied') || lower.includes('row-level security')) {
        return 'permission';
      }
      if (
        lower.includes('jwt') ||
        lower.includes('session') ||
        lower.includes('not authenticated') ||
        lower.includes('auth')
      ) {
        return 'auth';
      }
      if (
        lower.includes('fetch') ||
        lower.includes('network') ||
        lower.includes('offline') ||
        lower.includes('timed out') ||
        lower.includes('timeout')
      ) {
        return 'network';
      }
    }
    return 'unknown';
  }

  const candidate = err as {
    name?: string;
    message?: string;
    code?: string;
    status?: number;
  };
  const code = candidate.code ?? '';
  const msg = (candidate.message ?? '').toLowerCase();

  // PostgreSQL 42501 covers both missing table GRANTs and RLS violations
  if (
    code === '42501' ||
    msg.includes('permission denied for table') ||
    msg.includes('permission denied for schema') ||
    msg.includes('row-level security policy')
  ) {
    return 'permission';
  }

  // Auth / expired JWT / missing session errors
  if (
    candidate.status === 401 ||
    candidate.name === 'AuthSessionMissingError' ||
    candidate.name === 'AuthApiError' ||
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    code === 'PGRST303' ||
    msg.includes('jwt expired') ||
    msg.includes('invalid jwt') ||
    msg.includes('no active authenticated session') ||
    msg.includes('session expired') ||
    msg.includes('session not found') ||
    msg.includes('refresh token') ||
    msg.includes('not authenticated')
  ) {
    return 'auth';
  }

  // Transient connectivity failures
  if (
    candidate.name === 'AuthRetryableFetchError' ||
    candidate.name === 'TypeError' ||
    candidate.status === 0 ||
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('load failed') ||
    msg.includes('offline') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('aborted')
  ) {
    return 'network';
  }

  return 'unknown';
}

export interface AuthenticatedSessionResult {
  ok: boolean;
  userId?: string;
  error?: string;
  errorKind?: CloudErrorKind;
}

/**
 * Verifies that the Supabase client currently holds a valid, non-expired authenticated
 * session (refreshing it once if expiring soon) before sending PostgREST queries.
 * Prevents requests from accidentally executing under the unauthenticated `anon` role
 * or under a mismatched account's session.
 */
export async function ensureAuthenticatedSession(
  expectedUserId?: string
): Promise<AuthenticatedSessionResult> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      ok: false,
      error: 'Supabase client is not configured.',
      errorKind: 'unknown',
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: false,
      error: 'Device is currently offline.',
      errorKind: 'network',
    };
  }

  try {
    const { data, error } = await withTimeout(
      supabase.auth.getSession(),
      10_000,
      'Authentication session verification timed out.'
    );
    if (error) {
      return {
        ok: false,
        error: error.message || 'Unable to verify authentication session.',
        errorKind: classifySupabaseError(error),
      };
    }

    const session = data.session;
    if (!session?.access_token || !session.user?.id) {
      return {
        ok: false,
        error: 'No active authenticated session. Please sign in again.',
        errorKind: 'auth',
      };
    }

    if (expectedUserId && session.user.id !== expectedUserId) {
      return {
        ok: false,
        error: 'Authenticated account mismatch. Please sign in again.',
        errorKind: 'auth',
      };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const expiresSoon = typeof session.expires_at === 'number' && session.expires_at <= nowSec + 30;

    if (expiresSoon) {
      if (!refreshInFlightPromise) {
        refreshInFlightPromise = (async () => {
          try {
            const refreshed = await withTimeout(
              supabase.auth.refreshSession(),
              10_000,
              'Session refresh timed out. Please try again.'
            );
            if (
              refreshed.error ||
              !refreshed.data.session?.access_token ||
              !refreshed.data.session.user?.id
            ) {
              return {
                ok: false,
                error: refreshed.error?.message || 'Your session expired. Please sign in again.',
                errorKind: refreshed.error
                  ? classifySupabaseError(refreshed.error)
                  : ('auth' as CloudErrorKind),
              };
            }
            return {
              ok: true,
              userId: refreshed.data.session.user.id,
            };
          } catch (refreshErr) {
            return {
              ok: false,
              error:
                refreshErr instanceof Error
                  ? refreshErr.message
                  : 'Unable to refresh authentication session.',
              errorKind: classifySupabaseError(refreshErr),
            };
          } finally {
            refreshInFlightPromise = null;
          }
        })();
      }

      const refreshRes = await refreshInFlightPromise;
      if (!refreshRes.ok || !refreshRes.userId) {
        return refreshRes;
      }

      if (expectedUserId && refreshRes.userId !== expectedUserId) {
        return {
          ok: false,
          error: 'Authenticated account changed. Please sign in again.',
          errorKind: 'auth',
        };
      }

      return { ok: true, userId: refreshRes.userId };
    }

    return { ok: true, userId: session.user.id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to verify authentication session.',
      errorKind: classifySupabaseError(err),
    };
  }
}
