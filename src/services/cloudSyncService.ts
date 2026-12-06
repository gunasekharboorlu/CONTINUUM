import type {
  ApplicationFormData,
  ApplicationStateRecord,
  AuthUser,
  CloudErrorKind,
  ConflictRecord,
  DocumentMetadata,
  LocalDocumentRecord,
  WorkingContext,
} from '../types/application';
import { SCHEMA_VERSION } from '../types/application';
import { deepClone } from '../utils/format';
import {
  analyzeAndMergeFormStates,
  buildConflictRecord,
} from './conflictResolutionService';
import {
  cacheDownloadedLocalDocument,
  commitCloudSyncSafely,
  enqueueSyncOperation,
  getApplicationStorageId,
  getLocalDocument,
  getPendingDocumentCleanups,
  getPendingSyncOperations,
  loadApplicationState,
  recoverStaleSyncOperations,
  removeDocumentCleanup,
  removeSyncOperation,
  saveApplicationState,
  saveConflictRecord,
  updateDocumentCleanup,
  updateLocalDocumentMetadata,
  updateSyncOperation,
} from './localPersistenceService';
import {
  CloudOperationError,
  classifySupabaseError,
  ensureAuthenticatedSession,
  getSupabaseClient,
  isSupabaseConfigured,
  withTimeout,
} from './supabaseClient';

export interface CloudApplicationRow {
  id: string;
  user_id: string;
  schema_version: number;
  version: number;
  last_operation_id: string | null;
  device_id: string;
  workflow_status: 'in_progress' | 'submitted';
  submitted_at: string | null;
  state_payload: {
    formData: ApplicationFormData;
    workingContext: WorkingContext;
  };
  updated_at: string;
}

export interface CloudApplicationWritePayload {
  user_id: string;
  schema_version: number;
  version: number;
  last_operation_id: string;
  device_id: string;
  workflow_status: 'in_progress' | 'submitted';
  submitted_at: string | null;
  state_payload: {
    formData: ApplicationFormData;
    workingContext: WorkingContext;
  };
  updated_at: string;
}

export interface CloudSyncTransport {
  isConfigured(): boolean;
  isOnline(): boolean;
  fetchApplication(userId: string): Promise<CloudApplicationRow | null>;
  insertApplication(payload: CloudApplicationWritePayload): Promise<{ id: string }>;
  updateApplication(
    rowId: string,
    expectedVersion: number,
    payload: CloudApplicationWritePayload
  ): Promise<{ id: string } | null>;
  insertSnapshot(params: {
    user_id: string;
    application_id: string;
    version: number;
    device_id: string;
    state_payload: CloudApplicationWritePayload['state_payload'];
  }): Promise<void>;
  uploadDocument(
    storagePath: string,
    blob: Blob,
    contentType: string
  ): Promise<{ error: string | null }>;
  downloadDocument(storagePath: string): Promise<{ blob: Blob | null; error: string | null }>;
  deleteDocument?(storagePath: string): Promise<{ error: string | null }>;
  checkDeviceRevoked?(
    userId: string,
    deviceId: string
  ): Promise<{ revoked: boolean; error: string | null; errorKind?: CloudErrorKind | null }>;
}

export interface CloudSyncResult {
  status:
    | 'synced'
    | 'conflict'
    | 'offline'
    | 'unconfigured'
    | 'unauthenticated'
    | 'device_revoked'
    | 'deferred'
    | 'error';
  updatedRecord?: ApplicationStateRecord;
  conflict?: ConflictRecord;
  errorMessage?: string;
  errorKind?: CloudErrorKind;
  hasPendingNewerEdits?: boolean;
}

export interface DocumentCleanupResult {
  deletedPaths: string[];
  skippedActivePaths: string[];
  failedCount: number;
  firstError: string | null;
}

export interface SupabaseAuthLike {
  getUser(): Promise<{
    data: {
      user: {
        id: string;
        email?: string | null;
        user_metadata?: Record<string, unknown>;
      } | null;
    };
    error: { message?: string; status?: number; name?: string } | null;
  }>;
  getSession(): Promise<{
    data: {
      session: {
        access_token?: string;
        expires_at?: number;
        user?: {
          id: string;
          email?: string | null;
          user_metadata?: Record<string, unknown>;
        } | null;
      } | null;
    };
    error: { message?: string; status?: number; name?: string } | null;
  }>;
  refreshSession?(): Promise<{
    data: {
      session: {
        access_token?: string;
        user?: {
          id: string;
          email?: string | null;
          user_metadata?: Record<string, unknown>;
        } | null;
      } | null;
    };
    error: { message?: string; status?: number; name?: string } | null;
  }>;
}

export interface SignInEmailResult {
  user: AuthUser | null;
  emailNotConfirmed?: boolean;
  error: string | null;
}

export interface SignUpEmailResult {
  user: AuthUser | null;
  needsConfirmation: boolean;
  existingAccount?: boolean;
  error: string | null;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function buildDeterministicOperationId(
  deviceId: string,
  localVersion: number
): string {
  return `op_${deviceId}_v${localVersion}`;
}

export function isValidUserStoragePath(userId: string, storagePath: string): boolean {
  if (!userId || !storagePath) return false;
  const prefix = `${userId}/`;
  if (!storagePath.startsWith(prefix)) return false;
  if (storagePath.length <= prefix.length) return false;
  if (storagePath.includes('..') || storagePath.includes('\\') || storagePath.includes('\0')) {
    return false;
  }
  return true;
}

export const defaultSupabaseTransport: CloudSyncTransport = {
  isConfigured: () => isSupabaseConfigured && getSupabaseClient() !== null,
  isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine),

  async fetchApplication(userId: string): Promise<CloudApplicationRow | null> {
    const supabase = getSupabaseClient();
    if (!supabase) return null;

    const sessionCheck = await ensureAuthenticatedSession(userId);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      throw new CloudOperationError(
        sessionCheck.error ?? 'Authentication session is not ready.',
        sessionCheck.errorKind ?? 'auth'
      );
    }

    const { data, error } = await supabase
      .from('student_applications')
      .select('*')
      .eq('user_id', sessionCheck.userId)
      .maybeSingle<CloudApplicationRow>();

    if (error) {
      throw new CloudOperationError(error.message, classifySupabaseError(error), error.code);
    }
    if (data && data.user_id !== sessionCheck.userId) {
      throw new CloudOperationError(
        'Cloud application record does not belong to the authenticated account.',
        'auth'
      );
    }
    return data;
  },

  async insertApplication(payload: CloudApplicationWritePayload): Promise<{ id: string }> {
    const supabase = getSupabaseClient();
    if (!supabase) throw new Error('Supabase client is not configured.');

    const sessionCheck = await ensureAuthenticatedSession(payload.user_id);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      throw new CloudOperationError(
        sessionCheck.error ?? 'Authentication session is not ready.',
        sessionCheck.errorKind ?? 'auth'
      );
    }

    const { data, error } = await supabase
      .from('student_applications')
      .insert({
        ...payload,
        user_id: sessionCheck.userId,
      })
      .select('id')
      .single<{ id: string }>();

    if (error || !data) {
      throw new CloudOperationError(
        error?.message ?? 'Failed to insert application record.',
        error ? classifySupabaseError(error) : 'unknown',
        error?.code
      );
    }
    return data;
  },

  async updateApplication(
    rowId: string,
    expectedVersion: number,
    payload: CloudApplicationWritePayload
  ): Promise<{ id: string } | null> {
    const supabase = getSupabaseClient();
    if (!supabase) throw new Error('Supabase client is not configured.');

    const sessionCheck = await ensureAuthenticatedSession(payload.user_id);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      throw new CloudOperationError(
        sessionCheck.error ?? 'Authentication session is not ready.',
        sessionCheck.errorKind ?? 'auth'
      );
    }

    const { data, error } = await supabase
      .from('student_applications')
      .update({
        ...payload,
        user_id: sessionCheck.userId,
      })
      .eq('id', rowId)
      .eq('user_id', sessionCheck.userId)
      .eq('version', expectedVersion)
      .select('id')
      .maybeSingle<{ id: string }>();

    if (error) {
      throw new CloudOperationError(error.message, classifySupabaseError(error), error.code);
    }
    return data;
  },

  async insertSnapshot(params): Promise<void> {
    const supabase = getSupabaseClient();
    if (!supabase) throw new Error('Supabase client is not configured.');

    const sessionCheck = await ensureAuthenticatedSession(params.user_id);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      throw new CloudOperationError(
        sessionCheck.error ?? 'Authentication session is not ready.',
        sessionCheck.errorKind ?? 'auth'
      );
    }

    const { error } = await supabase
      .from('application_snapshots')
      .upsert(
        {
          ...params,
          user_id: sessionCheck.userId,
        },
        { onConflict: 'application_id,version', ignoreDuplicates: true }
      );

    if (error) {
      throw new CloudOperationError(error.message, classifySupabaseError(error), error.code);
    }
  },

  async uploadDocument(storagePath: string, blob: Blob, contentType: string) {
    const supabase = getSupabaseClient();
    if (!supabase) return { error: 'Supabase client is not configured.' };

    const pathOwner = storagePath.split('/')[0];
    const sessionCheck = await ensureAuthenticatedSession(pathOwner || undefined);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      return { error: sessionCheck.error ?? 'Authentication session is not ready.' };
    }
    if (!isValidUserStoragePath(sessionCheck.userId, storagePath)) {
      return { error: 'Document storage path does not match the authenticated user.' };
    }

    const { error } = await supabase.storage
      .from('application-documents')
      .upload(storagePath, blob, {
        upsert: true,
        contentType,
      });

    return { error: error ? error.message : null };
  },

  async downloadDocument(storagePath: string) {
    const supabase = getSupabaseClient();
    if (!supabase) return { blob: null, error: 'Supabase client is not configured.' };

    const pathOwner = storagePath.split('/')[0];
    const sessionCheck = await ensureAuthenticatedSession(pathOwner || undefined);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      return { blob: null, error: sessionCheck.error ?? 'Authentication session is not ready.' };
    }
    if (!isValidUserStoragePath(sessionCheck.userId, storagePath)) {
      return { blob: null, error: 'Document storage path does not match the authenticated user.' };
    }

    const { data, error } = await supabase.storage
      .from('application-documents')
      .download(storagePath);

    if (error || !data) {
      return { blob: null, error: error?.message ?? 'Unable to download document.' };
    }
    return { blob: data, error: null };
  },

  async deleteDocument(storagePath: string) {
    const supabase = getSupabaseClient();
    if (!supabase) return { error: 'Supabase client is not configured.' };

    const pathOwner = storagePath.split('/')[0];
    const sessionCheck = await ensureAuthenticatedSession(pathOwner || undefined);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      return { error: sessionCheck.error ?? 'Authentication session is not ready.' };
    }
    if (!isValidUserStoragePath(sessionCheck.userId, storagePath)) {
      return { error: 'Document storage path does not match the authenticated user.' };
    }

    const { error } = await supabase.storage
      .from('application-documents')
      .remove([storagePath]);

    return { error: error ? error.message : null };
  },

  async checkDeviceRevoked(userId: string, deviceId: string) {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return { revoked: false, error: 'Supabase client is not configured.', errorKind: 'unknown' };
    }

    const sessionCheck = await ensureAuthenticatedSession(userId);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      return {
        revoked: false,
        error: sessionCheck.error ?? 'Authentication session is not ready.',
        errorKind: sessionCheck.errorKind ?? 'auth',
      };
    }

    const { data, error } = await supabase
      .from('user_devices')
      .select('revoked')
      .eq('user_id', sessionCheck.userId)
      .eq('device_id', deviceId)
      .maybeSingle<{ revoked: boolean }>();

    if (error) {
      return {
        revoked: false,
        error: error.message,
        errorKind: classifySupabaseError(error),
      };
    }

    return { revoked: Boolean(data?.revoked), error: null, errorKind: null };
  },
};

function mapAuthUser(user: {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown>;
}): AuthUser {
  return {
    id: user.id,
    email: user.email ?? '',
    fullName: (user.user_metadata?.full_name as string | undefined) ?? undefined,
  };
}

function isNetworkFailureError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return true;
  }
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: string; message?: string; status?: number; kind?: string };
  if (candidate.kind === 'network') {
    return true;
  }
  if (
    candidate.status === 400 ||
    candidate.status === 401 ||
    candidate.status === 403 ||
    candidate.status === 404 ||
    candidate.status === 422
  ) {
    return false;
  }
  if (candidate.name === 'AuthRetryableFetchError' || candidate.name === 'TypeError') {
    return true;
  }
  const msg = (candidate.message ?? '').toLowerCase();
  return (
    candidate.status === 0 ||
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('fetch') ||
    msg.includes('offline') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('aborted')
  );
}

function formatSignInError(err: { message?: string; code?: string; status?: number }): {
  message: string;
  emailNotConfirmed: boolean;
} {
  const raw = err.message ?? '';
  const lower = raw.toLowerCase();
  const code = (err.code ?? '').toLowerCase();

  if (code === 'email_not_confirmed' || lower.includes('email not confirmed')) {
    return {
      emailNotConfirmed: true,
      message:
        'Your email address has not been confirmed yet. Open the verification email in your inbox, or resend a confirmation link below.',
    };
  }

  if (
    code === 'invalid_credentials' ||
    lower.includes('invalid login credentials') ||
    lower.includes('invalid email or password')
  ) {
    return {
      emailNotConfirmed: false,
      message: 'Incorrect email address or password. Please check your credentials and try again.',
    };
  }

  if (err.status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      emailNotConfirmed: false,
      message: 'Too many sign-in attempts. Please wait a moment and try again.',
    };
  }

  if (isNetworkFailureError(err)) {
    return {
      emailNotConfirmed: false,
      message: 'Unable to reach the authentication service. Please check your internet connection and try again.',
    };
  }

  return {
    emailNotConfirmed: false,
    message: raw || 'Unable to log in right now. Please try again.',
  };
}

function formatSignUpError(err: { message?: string; code?: string; status?: number }): {
  message: string;
  existingAccount: boolean;
} {
  const raw = err.message ?? '';
  const lower = raw.toLowerCase();
  const code = (err.code ?? '').toLowerCase();

  if (
    code === 'user_already_exists' ||
    code === 'email_exists' ||
    lower.includes('already registered') ||
    lower.includes('already exists') ||
    lower.includes('duplicate')
  ) {
    return {
      existingAccount: true,
      message: 'An account with this email address already exists. Please log in instead.',
    };
  }

  if (err.status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      existingAccount: false,
      message:
        'Too many registration attempts right now. Please wait a minute and try again.',
    };
  }

  if (lower.includes('password') && (lower.includes('weak') || lower.includes('short') || lower.includes('character'))) {
    return {
      existingAccount: false,
      message: 'Please choose a stronger password with at least 6 characters.',
    };
  }

  if (lower.includes('invalid') && lower.includes('email')) {
    return {
      existingAccount: false,
      message: 'Please enter a valid email address.',
    };
  }

  if (isNetworkFailureError(err)) {
    return {
      existingAccount: false,
      message: 'Unable to reach the registration service. Please check your internet connection and try again.',
    };
  }

  return {
    existingAccount: false,
    message: raw || 'Unable to create your account right now. Please try again.',
  };
}

/**
 * Resolves the authenticated student user reliably without hanging or rejecting valid returning users:
 * 1. Calls `getSession()` first (bounded by a timeout) so Supabase completes any pending
 *    URL confirmation token exchange and refreshes an expired access token via its refresh token.
 * 2. When offline: returns the locally persisted session user so `draft:${userId}` stays available.
 * 3. When online: verifies the active session with `getUser()`. If `getUser()` returns an auth error
 *    due to a stale access token, attempts ONE `refreshSession()` before concluding the user is signed out.
 *    Falls back to the local session ONLY on transient network errors (never on 401/403 rejections).
 */
export async function getCurrentAuthUser(options?: {
  authClient?: SupabaseAuthLike;
  isOnline?: boolean;
}): Promise<AuthUser | null> {
  const authClient = options?.authClient ?? getSupabaseClient()?.auth;
  if (!authClient) return null;

  const isOnline =
    options?.isOnline ?? (typeof navigator === 'undefined' ? true : navigator.onLine);

  let sessionUser: AuthUser | null = null;
  let sessionExpiredSoon = false;
  let hadSessionCheckError = false;

  try {
    const { data, error } = await withTimeout(
      authClient.getSession(),
      10_000,
      'Session lookup timed out.'
    );
    if (!error && data.session?.user?.id) {
      sessionUser = mapAuthUser(data.session.user);
      const nowSec = Math.floor(Date.now() / 1000);
      sessionExpiredSoon =
        typeof data.session.expires_at === 'number' && data.session.expires_at <= nowSec + 30;
    } else if (error) {
      hadSessionCheckError = true;
    }
  } catch {
    hadSessionCheckError = true;
  }

  if (!isOnline) {
    return sessionUser;
  }

  // If no local session exists and getSession() succeeded cleanly, avoid an unnecessary
  // server round-trip when there is no token, unless a mock/custom client wants getUser checked.
  if (!sessionUser && !hadSessionCheckError && !options?.authClient) {
    return null;
  }

  // Proactively refresh an expired access token before validating with getUser()
  if (sessionUser && sessionExpiredSoon && authClient.refreshSession) {
    try {
      const refreshed = await withTimeout(
        authClient.refreshSession(),
        10_000,
        'Session refresh timed out.'
      );
      if (!refreshed.error && refreshed.data.session?.user?.id) {
        sessionUser = mapAuthUser(refreshed.data.session.user);
      }
    } catch {
      // Fall through to getUser() verification
    }
  }

  try {
    const { data, error } = await withTimeout(
      authClient.getUser(),
      10_000,
      'User verification timed out.'
    );
    if (!error && data.user?.id) {
      return mapAuthUser(data.user);
    }

    if (error && isNetworkFailureError(error)) {
      return sessionUser;
    }

    // If getUser rejected an expired token while a session was present, attempt ONE refresh
    if (error && sessionUser && authClient.refreshSession) {
      try {
        const refreshed = await withTimeout(
          authClient.refreshSession(),
          10_000,
          'Session refresh timed out.'
        );
        if (!refreshed.error && refreshed.data.session?.user?.id) {
          return mapAuthUser(refreshed.data.session.user);
        }
      } catch (refreshErr) {
        if (isNetworkFailureError(refreshErr)) {
          return sessionUser;
        }
      }
    }

    return null;
  } catch (err) {
    if (isNetworkFailureError(err)) {
      return sessionUser;
    }
    return null;
  }
}

export async function signInWithEmail(
  email: string,
  password: string
): Promise<SignInEmailResult> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { user: null, error: 'Cloud account service is not configured for this portal.' };
  }

  const trimmedEmail = email.trim().toLowerCase();
  if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
    return { user: null, error: 'Please enter a valid email address.' };
  }
  if (!password) {
    return { user: null, error: 'Please enter your password.' };
  }

  try {
    const { data, error } = await withTimeout(
      supabase.auth.signInWithPassword({ email: trimmedEmail, password }),
      15_000,
      'Sign in timed out. Please check your internet connection and try again.'
    );

    if (error) {
      const formatted = formatSignInError(error);
      return {
        user: null,
        emailNotConfirmed: formatted.emailNotConfirmed,
        error: formatted.message,
      };
    }

    if (!data.user?.id || !data.session?.access_token) {
      return {
        user: null,
        error: 'Unable to establish an authenticated session. Please try logging in again.',
      };
    }

    return {
      user: {
        id: data.user.id,
        email: data.user.email ?? trimmedEmail,
        fullName: (data.user.user_metadata?.full_name as string | undefined) ?? undefined,
      },
      error: null,
    };
  } catch (err) {
    const formatted = formatSignInError(
      err instanceof Error ? { message: err.message } : { message: 'Unable to log in right now.' }
    );
    return {
      user: null,
      emailNotConfirmed: formatted.emailNotConfirmed,
      error: formatted.message,
    };
  }
}

export async function signUpWithEmail(
  email: string,
  password: string,
  fullName: string
): Promise<SignUpEmailResult> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      user: null,
      needsConfirmation: false,
      error: 'Cloud account service is not configured for this portal.',
    };
  }

  const trimmedName = fullName.trim();
  const trimmedEmail = email.trim().toLowerCase();

  if (!trimmedName) {
    return {
      user: null,
      needsConfirmation: false,
      error: 'Please enter your full name.',
    };
  }
  if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
    return {
      user: null,
      needsConfirmation: false,
      error: 'Please enter a valid email address.',
    };
  }
  if (password.length < 6) {
    return {
      user: null,
      needsConfirmation: false,
      error: 'Password must be at least 6 characters long.',
    };
  }

  const emailRedirectTo =
    typeof window !== 'undefined'
      ? `${window.location.origin}/login?confirmed=1`
      : undefined;

  try {
    const { data, error } = await withTimeout(
      supabase.auth.signUp({
        email: trimmedEmail,
        password,
        options: {
          data: { full_name: trimmedName },
          emailRedirectTo,
        },
      }),
      15_000,
      'Registration timed out. Please check your internet connection and try again.'
    );

    if (error) {
      const formatted = formatSignUpError(error);
      return {
        user: null,
        needsConfirmation: false,
        existingAccount: formatted.existingAccount,
        error: formatted.message,
      };
    }

    if (!data.user) {
      return { user: null, needsConfirmation: true, error: null };
    }

    // When email confirmation is enabled, Supabase returns a synthetic user object with
    // `identities: []` and `session: null` when the email is already registered.
    if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return {
        user: null,
        needsConfirmation: false,
        existingAccount: true,
        error: 'An account with this email address already exists. Please log in instead.',
      };
    }

    return {
      user:
        data.session?.access_token && data.user.id
          ? {
              id: data.user.id,
              email: data.user.email ?? trimmedEmail,
              fullName: trimmedName,
            }
          : null,
      needsConfirmation: !data.session?.access_token,
      error: null,
    };
  } catch (err) {
    const formatted = formatSignUpError(
      err instanceof Error
        ? { message: err.message }
        : { message: 'Unable to create your account right now.' }
    );
    return {
      user: null,
      needsConfirmation: false,
      existingAccount: formatted.existingAccount,
      error: formatted.message,
    };
  }
}

export async function resendConfirmationEmail(
  email: string
): Promise<{ ok: boolean; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: false, error: 'Cloud account service is not configured for this portal.' };
  }

  const trimmedEmail = email.trim().toLowerCase();
  if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
    return { ok: false, error: 'Please enter a valid email address first.' };
  }

  const emailRedirectTo =
    typeof window !== 'undefined'
      ? `${window.location.origin}/login?confirmed=1`
      : undefined;

  try {
    const { error } = await withTimeout(
      supabase.auth.resend({
        type: 'signup',
        email: trimmedEmail,
        options: { emailRedirectTo },
      }),
      15_000,
      'Resend request timed out. Please try again.'
    );
    if (error) {
      return {
        ok: false,
        error: error.message || 'Unable to resend confirmation email right now.',
      };
    }
    return { ok: true, error: null };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to resend confirmation email right now.',
    };
  }
}

export async function signOutAccount(): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  try {
    await withTimeout(supabase.auth.signOut({ scope: 'local' }), 5_000, 'Sign out timed out.');
  } catch {
    try {
      await withTimeout(supabase.auth.signOut(), 5_000, 'Sign out timed out.');
    } catch {
      // Ignore network sign-out errors after clearing local state
    }
  }
}

export async function fetchCloudApplication(
  userId: string,
  transport: CloudSyncTransport = defaultSupabaseTransport
): Promise<CloudApplicationRow | null> {
  return transport.fetchApplication(userId);
}

/**
 * Downloads a cloud-stored document strictly scoped to the authenticated user's own folder prefix.
 */
export async function downloadCloudDocument(
  userId: string,
  storagePath: string,
  transport: CloudSyncTransport = defaultSupabaseTransport
): Promise<{ blob: Blob | null; error: string | null }> {
  if (!isValidUserStoragePath(userId, storagePath)) {
    return { blob: null, error: 'Invalid document path.' };
  }
  if (!transport.isConfigured() || !transport.isOnline()) {
    return { blob: null, error: 'Cloud storage is currently unavailable.' };
  }
  return transport.downloadDocument(storagePath);
}

/**
 * Securely retrieves a cloud document from the private Storage bucket, validates user ownership
 * (and image MIME type for profile photographs), and caches the downloaded Blob in IndexedDB.
 */
export async function fetchAndCacheCloudDocument(
  applicationId: string,
  userId: string,
  doc: DocumentMetadata,
  transport: CloudSyncTransport = defaultSupabaseTransport
): Promise<{ record: LocalDocumentRecord | null; blob: Blob | null; error: string | null }> {
  if (applicationId !== getApplicationStorageId(userId)) {
    return { record: null, blob: null, error: 'Document ownership mismatch.' };
  }

  const existing = await getLocalDocument(doc.id, applicationId);
  if (existing?.fileBlob) {
    return { record: existing, blob: existing.fileBlob, error: null };
  }

  if (!doc.storagePath || !isValidUserStoragePath(userId, doc.storagePath)) {
    return { record: null, blob: null, error: 'Invalid document path.' };
  }

  const downloadRes = await downloadCloudDocument(userId, doc.storagePath, transport);
  if (downloadRes.error || !downloadRes.blob) {
    return {
      record: null,
      blob: null,
      error: downloadRes.error ?? 'Unable to download document.',
    };
  }

  if (doc.category === 'profile_photo') {
    const resolvedType = downloadRes.blob.type || doc.mimeType;
    if (resolvedType && !resolvedType.startsWith('image/')) {
      return {
        record: null,
        blob: null,
        error: 'Downloaded profile photo is not a valid image.',
      };
    }
  }

  const cached = await cacheDownloadedLocalDocument(applicationId, doc, downloadRes.blob);
  return { record: cached, blob: cached.fileBlob, error: null };
}

/**
 * Processes durably queued Storage deletions for obsolete/removed documents.
 * - Verifies strict `${userId}/` path ownership before attempting deletion.
 * - Never deletes any path still referenced by active application documents.
 * - Removes queue entries only after Storage confirms deletion.
 */
export async function processPendingDocumentCleanups(
  userId: string,
  activeDocuments: DocumentMetadata[],
  transport: CloudSyncTransport = defaultSupabaseTransport
): Promise<DocumentCleanupResult> {
  const result: DocumentCleanupResult = {
    deletedPaths: [],
    skippedActivePaths: [],
    failedCount: 0,
    firstError: null,
  };

  if (!userId) return result;

  const queued = await getPendingDocumentCleanups(userId);
  if (queued.length === 0) return result;

  // Guard against deleting any path referenced in either the passed active list or persisted record
  const activePaths = new Set<string>();
  for (const doc of activeDocuments) {
    if (doc.storagePath) activePaths.add(doc.storagePath);
  }
  const latestPersisted = await loadApplicationState(getApplicationStorageId(userId), userId);
  if (latestPersisted) {
    for (const doc of latestPersisted.formData.documents) {
      if (doc.storagePath) activePaths.add(doc.storagePath);
    }
  }

  for (const item of queued) {
    if (item.userId !== userId || !isValidUserStoragePath(userId, item.storagePath)) {
      await removeDocumentCleanup(item.id);
      continue;
    }

    if (activePaths.has(item.storagePath)) {
      result.skippedActivePaths.push(item.storagePath);
      await removeDocumentCleanup(item.id);
      continue;
    }

    if (!transport.isConfigured() || !transport.isOnline() || !transport.deleteDocument) {
      // Remain durably queued until online/configured
      continue;
    }

    const { error } = await transport.deleteDocument(item.storagePath);
    if (error) {
      result.failedCount += 1;
      if (!result.firstError) result.firstError = error;
      await updateDocumentCleanup(item.id, {
        attempts: item.attempts + 1,
        lastError: error,
      });
    } else {
      await removeDocumentCleanup(item.id);
      result.deletedPaths.push(item.storagePath);
    }
  }

  return result;
}

/**
 * Uploads any locally retained documents for this application that have not yet been uploaded
 * to Supabase Storage. Verifies strict applicationId + userId ownership before upload.
 */
async function uploadPendingDocuments(
  applicationId: string,
  userId: string,
  documents: DocumentMetadata[],
  transport: CloudSyncTransport
): Promise<{ documents: DocumentMetadata[]; hasFailures: boolean; firstError: string | null }> {
  const updatedDocs: DocumentMetadata[] = [];
  let hasFailures = false;
  let firstError: string | null = null;

  for (const doc of documents) {
    if (doc.uploadStatus === 'uploaded' && doc.storagePath) {
      if (!isValidUserStoragePath(userId, doc.storagePath)) {
        hasFailures = true;
        if (!firstError) firstError = 'Document path ownership verification failed.';
        updatedDocs.push({
          ...doc,
          uploadStatus: 'upload_failed',
          storagePath: null,
          lastError: 'Document path ownership verification failed.',
        });
        continue;
      }
      updatedDocs.push(doc);
      continue;
    }

    const localFile = await getLocalDocument(doc.id, applicationId);
    if (!localFile) {
      // Document metadata exists without local bytes (e.g., synced metadata from another device)
      updatedDocs.push(doc);
      continue;
    }

    const safeFileName = doc.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `${userId}/${doc.category}/${doc.id}_${safeFileName}`;

    await updateLocalDocumentMetadata(
      doc.id,
      {
        uploadStatus: 'uploading',
        lastError: null,
      },
      applicationId
    );

    const { error } = await transport.uploadDocument(
      storagePath,
      localFile.fileBlob,
      doc.mimeType
    );

    if (error) {
      hasFailures = true;
      if (!firstError) firstError = error;
      const failed: DocumentMetadata = {
        ...doc,
        uploadStatus: 'upload_failed',
        lastError: error,
      };
      await updateLocalDocumentMetadata(
        doc.id,
        {
          uploadStatus: 'upload_failed',
          lastError: error,
        },
        applicationId
      );
      updatedDocs.push(failed);
    } else {
      const uploadedAt = new Date().toISOString();
      const succeeded: DocumentMetadata = {
        ...doc,
        uploadStatus: 'uploaded',
        storagePath,
        uploadedAt,
        lastError: null,
      };
      await updateLocalDocumentMetadata(
        doc.id,
        {
          uploadStatus: 'uploaded',
          storagePath,
          uploadedAt,
          lastError: null,
        },
        applicationId
      );
      updatedDocs.push(succeeded);
    }
  }

  return { documents: updatedDocs, hasFailures, firstError };
}

export async function queueLocalStateForSync(
  record: ApplicationStateRecord
): Promise<string | null> {
  if (!record.userId) return null;
  if (record.id !== getApplicationStorageId(record.userId)) {
    throw new Error('Refusing to queue sync operation for mismatched application ownership.');
  }
  const deterministicOpId = buildDeterministicOperationId(
    record.deviceId,
    record.localVersion
  );

  const queued = await enqueueSyncOperation({
    operationId: deterministicOpId,
    applicationId: record.id,
    userId: record.userId,
    baseVersion: record.baseVersion,
    targetLocalVersion: record.localVersion,
    createdAt: new Date().toISOString(),
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    status: 'pending',
  });

  return queued.operationId;
}

/**
 * Synchronizes a local application record with Supabase using optimistic version checking,
 * deterministic idempotent operation IDs, retry backoff, in-flight race protection,
 * revoked-device verification, durable Storage cleanup, strict per-user isolation,
 * and non-destructive 3-way conflict detection.
 * Never marks data as synced until the server confirms persistence.
 */
export async function syncApplicationWithCloud(
  record: ApplicationStateRecord,
  options?: {
    forceResolveVersion?: number;
    ignoreBackoff?: boolean;
    transport?: CloudSyncTransport;
    attemptDepth?: number;
    getLatestLocalRecord?: () => ApplicationStateRecord | null;
    isSessionStillCurrent?: () => boolean;
  }
): Promise<CloudSyncResult> {
  const transport = options?.transport ?? defaultSupabaseTransport;
  const attemptDepth = options?.attemptDepth ?? 0;
  const isCurrent = options?.isSessionStillCurrent ?? (() => true);

  if (!transport.isConfigured()) {
    return { status: 'unconfigured' };
  }
  if (!transport.isOnline()) {
    return { status: 'offline' };
  }
  if (!record.userId) {
    return { status: 'unauthenticated' };
  }
  const userId = record.userId;
  if (record.id !== getApplicationStorageId(userId)) {
    return {
      status: 'unauthenticated',
      errorMessage: 'Application ownership mismatch detected.',
      errorKind: 'auth',
    };
  }
  if (!isCurrent()) {
    return { status: 'deferred', errorMessage: 'Session changed before sync started.' };
  }

  const syncedLocalVersion = record.localVersion;

  await recoverStaleSyncOperations(record.id, userId);
  const pendingOps = await getPendingSyncOperations(record.id, userId);
  let currentOp = pendingOps[0] ?? null;

  // Enforce exponential retry backoff unless explicitly bypassed (e.g. online reconnect)
  if (
    currentOp &&
    !options?.ignoreBackoff &&
    currentOp.nextRetryAt &&
    new Date(currentOp.nextRetryAt).getTime() > Date.now()
  ) {
    return { status: 'deferred' };
  }

  // Ensure the queued operation matches the current localVersion (prevents stale operationId suppression)
  if (
    record.hasUnsyncedChanges &&
    (!currentOp || currentOp.targetLocalVersion < syncedLocalVersion)
  ) {
    await queueLocalStateForSync(record);
    const refreshedOps = await getPendingSyncOperations(record.id, userId);
    currentOp =
      refreshedOps.find((op) => op.targetLocalVersion === syncedLocalVersion) ??
      refreshedOps[0] ??
      null;
  }

  const operationId =
    currentOp && currentOp.targetLocalVersion === syncedLocalVersion
      ? currentOp.operationId
      : buildDeterministicOperationId(record.deviceId, syncedLocalVersion);

  if (currentOp) {
    await updateSyncOperation(userId, currentOp.operationId, {
      status: 'processing',
      createdAt: new Date().toISOString(),
    });
  }

  // Persist operationId locally before sending (without clobbering newer edits)
  if (record.lastOperationId !== operationId) {
    const latestInMemory = options?.getLatestLocalRecord?.();
    const safeInMemory =
      latestInMemory && latestInMemory.id === record.id && latestInMemory.userId === userId
        ? latestInMemory
        : null;
    const latestBeforeSend = safeInMemory ?? (await loadApplicationState(record.id, userId));
    if (!latestBeforeSend || latestBeforeSend.localVersion <= syncedLocalVersion) {
      record = {
        ...record,
        lastOperationId: operationId,
      };
      await saveApplicationState(record);
    } else {
      record = {
        ...record,
        lastOperationId: operationId,
      };
    }
  }

  const getScopedLatestInMemory = (): ApplicationStateRecord | null => {
    const candidate = options?.getLatestLocalRecord?.() ?? null;
    if (!candidate || candidate.id !== record.id || candidate.userId !== userId) {
      return null;
    }
    return candidate;
  };

  try {
    // Verify device has not been revoked before pushing any data to cloud
    if (transport.checkDeviceRevoked) {
      const revokedStatus = await transport.checkDeviceRevoked(userId, record.deviceId);
      if (!isCurrent()) {
        if (currentOp) {
          await updateSyncOperation(userId, currentOp.operationId, { status: 'pending' });
        }
        return { status: 'deferred' };
      }
      if (revokedStatus.error) {
        throw new CloudOperationError(
          revokedStatus.error,
          revokedStatus.errorKind ?? classifySupabaseError({ message: revokedStatus.error })
        );
      }
      if (revokedStatus.revoked) {
        if (currentOp) {
          await updateSyncOperation(userId, currentOp.operationId, {
            status: 'failed',
            lastError: 'Device session revoked',
          });
        }
        return {
          status: 'device_revoked',
          errorMessage: 'This device session has been revoked. Please sign in again.',
        };
      }
    }

    const cloudRow = await transport.fetchApplication(userId);
    if (!isCurrent()) {
      if (currentOp) {
        await updateSyncOperation(userId, currentOp.operationId, { status: 'pending' });
      }
      return { status: 'deferred' };
    }

    if (cloudRow && cloudRow.user_id !== userId) {
      throw new CloudOperationError('Cloud application ownership mismatch detected.', 'auth');
    }

    // Idempotency check: if server already committed this exact operationId, verify snapshot & cleanups
    if (cloudRow && cloudRow.last_operation_id === operationId) {
      await transport.insertSnapshot({
        user_id: userId,
        application_id: cloudRow.id,
        version: cloudRow.version,
        device_id: cloudRow.device_id,
        state_payload: cloudRow.state_payload,
      });

      const now = new Date().toISOString();
      const syncedCandidate: ApplicationStateRecord = {
        ...record,
        cloudVersion: cloudRow.version,
        baseVersion: cloudRow.version,
        localVersion: Math.max(syncedLocalVersion, cloudRow.version),
        lastOperationId: operationId,
        lastSyncedAt: now,
        hasUnsyncedChanges: false,
        baseFormData: deepClone(record.formData),
      };

      const commitResult = await commitCloudSyncSafely({
        syncedLocalVersion,
        syncedCandidate,
        syncedFormData: record.formData,
        nextCloudVersion: cloudRow.version,
        lastSyncedAt: now,
        inMemoryLatest: getScopedLatestInMemory(),
      });

      const cleanupRes = await processPendingDocumentCleanups(
        userId,
        commitResult.record.formData.documents,
        transport
      );
      if (cleanupRes.failedCount > 0) {
        throw new Error(
          cleanupRes.firstError ?? 'Failed to remove obsolete documents from cloud storage.'
        );
      }

      if (currentOp && currentOp.targetLocalVersion <= syncedLocalVersion) {
        await removeSyncOperation(userId, currentOp.operationId);
      }
      if (commitResult.hadNewerLocalEdits) {
        await queueLocalStateForSync(commitResult.record);
      }

      return {
        status: 'synced',
        updatedRecord: commitResult.record,
        hasPendingNewerEdits: commitResult.hadNewerLocalEdits,
      };
    }

    // Authoritative submitted-application lock:
    // Once submitted in cloud, RLS permanently prevents UPDATE/DELETE on student_applications.
    // Reconcile any stale offline device or read-only client to the authoritative submitted
    // cloud state instead of creating unresolvable conflicts or retrying rejected writes.
    if (cloudRow && cloudRow.workflow_status === 'submitted') {
      const now = new Date().toISOString();
      const adoptedSubmitted: ApplicationStateRecord = {
        ...record,
        cloudVersion: cloudRow.version,
        baseVersion: cloudRow.version,
        localVersion: Math.max(syncedLocalVersion, cloudRow.version),
        lastOperationId: cloudRow.last_operation_id ?? record.lastOperationId,
        lastEditedAt: cloudRow.updated_at,
        lastSyncedAt: now,
        hasUnsyncedChanges: false,
        formData: deepClone(cloudRow.state_payload.formData),
        workingContext: {
          ...deepClone(cloudRow.state_payload.workingContext),
          workflowStatus: 'submitted',
          submittedAt:
            cloudRow.submitted_at ??
            cloudRow.state_payload.workingContext.submittedAt ??
            now,
        },
        baseFormData: deepClone(cloudRow.state_payload.formData),
      };

      await saveApplicationState(adoptedSubmitted);
      const cleanupRes = await processPendingDocumentCleanups(
        userId,
        adoptedSubmitted.formData.documents,
        transport
      );
      if (cleanupRes.failedCount > 0) {
        throw new Error(
          cleanupRes.firstError ?? 'Failed to remove obsolete documents from cloud storage.'
        );
      }

      const pendingForApp = await getPendingSyncOperations(record.id, userId);
      for (const op of pendingForApp) {
        await removeSyncOperation(userId, op.operationId);
      }

      return {
        status: 'synced',
        updatedRecord: adoptedSubmitted,
        hasPendingNewerEdits: false,
      };
    }

    // Detect concurrent modification on another device
    const expectedBaseVersion = options?.forceResolveVersion ?? record.baseVersion;
    if (cloudRow && cloudRow.version > expectedBaseVersion) {
      if (!record.hasUnsyncedChanges) {
        // Local had no unsaved edits at sync start — check whether edits arrived mid-flight before pulling
        const now = new Date().toISOString();
        const pulledCandidate: ApplicationStateRecord = {
          ...record,
          cloudVersion: cloudRow.version,
          baseVersion: cloudRow.version,
          localVersion: Math.max(syncedLocalVersion, cloudRow.version),
          lastEditedAt: cloudRow.updated_at,
          lastSyncedAt: now,
          hasUnsyncedChanges: false,
          formData: deepClone(cloudRow.state_payload.formData),
          workingContext: deepClone(cloudRow.state_payload.workingContext),
          baseFormData: deepClone(cloudRow.state_payload.formData),
        };

        const commitResult = await commitCloudSyncSafely({
          syncedLocalVersion,
          syncedCandidate: pulledCandidate,
          syncedFormData: cloudRow.state_payload.formData,
          nextCloudVersion: cloudRow.version,
          lastSyncedAt: now,
          inMemoryLatest: getScopedLatestInMemory(),
          createInternalSnapshot: true,
        });

        const cleanupRes = await processPendingDocumentCleanups(
          userId,
          commitResult.record.formData.documents,
          transport
        );
        if (cleanupRes.failedCount > 0) {
          throw new Error(
            cleanupRes.firstError ?? 'Failed to remove obsolete documents from cloud storage.'
          );
        }

        if (currentOp && currentOp.targetLocalVersion <= syncedLocalVersion) {
          await removeSyncOperation(userId, currentOp.operationId);
        }
        if (commitResult.hadNewerLocalEdits) {
          await queueLocalStateForSync(commitResult.record);
        }

        return {
          status: 'synced',
          updatedRecord: commitResult.record,
          hasPendingNewerEdits: commitResult.hadNewerLocalEdits,
        };
      }

      // Both local and cloud diverged — run non-destructive 3-way merge
      const analysis = analyzeAndMergeFormStates(
        record.baseFormData,
        record.formData,
        cloudRow.state_payload.formData
      );

      if (analysis.conflicts.length > 0) {
        const conflictRecord = buildConflictRecord({
          applicationId: record.id,
          localVersion: record.localVersion,
          cloudVersion: cloudRow.version,
          localEditedAt: record.lastEditedAt,
          cloudEditedAt: cloudRow.updated_at,
          cloudDeviceId: cloudRow.device_id,
          localState: record.formData,
          cloudState: cloudRow.state_payload.formData,
          cloudWorkingContext: cloudRow.state_payload.workingContext,
          autoMergedFields: analysis.autoMergedFields,
          conflicts: analysis.conflicts,
        });

        await saveConflictRecord({ ...conflictRecord, userId });
        if (currentOp) {
          await updateSyncOperation(userId, currentOp.operationId, {
            status: 'failed',
            lastError: 'Version conflict detected',
          });
        }
        return { status: 'conflict', conflict: conflictRecord };
      }

      // Non-conflicting changes merged cleanly — continue pushing merged state on top of cloudVersion
      record = {
        ...record,
        formData: analysis.mergedData,
        baseVersion: cloudRow.version,
        cloudVersion: cloudRow.version,
      };
    }

    // If there are no unsynced local changes and cloud is not ahead (either already caught up
    // or no cloud record exists yet for an untouched draft), never create empty records or
    // redundant snapshot versions.
    if (!record.hasUnsyncedChanges) {
      const cleanupRes = await processPendingDocumentCleanups(
        userId,
        record.formData.documents,
        transport
      );
      if (cleanupRes.failedCount > 0) {
        throw new Error(
          cleanupRes.firstError ?? 'Failed to remove obsolete documents from cloud storage.'
        );
      }
      if (currentOp && currentOp.targetLocalVersion <= syncedLocalVersion) {
        await removeSyncOperation(userId, currentOp.operationId);
      }
      return {
        status: 'synced',
        updatedRecord: record,
        hasPendingNewerEdits: false,
      };
    }

    if (!isCurrent()) {
      if (currentOp) {
        await updateSyncOperation(userId, currentOp.operationId, { status: 'pending' });
      }
      return { status: 'deferred' };
    }

    // Upload any pending document Blobs to Supabase Storage
    const docUploadResult = await uploadPendingDocuments(
      record.id,
      userId,
      record.formData.documents,
      transport
    );
    const recordWithDocs: ApplicationStateRecord = {
      ...record,
      formData: {
        ...record.formData,
        documents: docUploadResult.documents,
      },
    };

    // Never mark application synced if any attached local document failed to upload to Storage
    if (docUploadResult.hasFailures) {
      const latestOnFail =
        getScopedLatestInMemory() ?? (await loadApplicationState(record.id, userId));
      if (!latestOnFail || latestOnFail.localVersion <= syncedLocalVersion) {
        await saveApplicationState(recordWithDocs);
      }
      throw new Error(
        docUploadResult.firstError ?? 'One or more attached documents failed to upload.'
      );
    }

    if (!isCurrent()) {
      if (currentOp) {
        await updateSyncOperation(userId, currentOp.operationId, { status: 'pending' });
      }
      return { status: 'deferred' };
    }

    const nextCloudVersion = (cloudRow?.version ?? 0) + 1;
    const nowIso = new Date().toISOString();

    const payload: CloudApplicationWritePayload = {
      user_id: userId,
      schema_version: SCHEMA_VERSION,
      version: nextCloudVersion,
      last_operation_id: operationId,
      device_id: recordWithDocs.deviceId,
      workflow_status: recordWithDocs.workingContext.workflowStatus,
      submitted_at: recordWithDocs.workingContext.submittedAt,
      state_payload: {
        formData: recordWithDocs.formData,
        workingContext: recordWithDocs.workingContext,
      },
      updated_at: nowIso,
    };

    let savedRowId: string | null = cloudRow?.id ?? null;

    if (cloudRow) {
      const updatedRow = await transport.updateApplication(
        cloudRow.id,
        cloudRow.version,
        payload
      );

      if (!updatedRow) {
        // Optimistic lock race: another device wrote between read and update.
        // Immediately re-fetch once to trigger safe 3-way merge / conflict detection.
        if (attemptDepth < 1) {
          return syncApplicationWithCloud(recordWithDocs, {
            ...options,
            ignoreBackoff: true,
            attemptDepth: attemptDepth + 1,
          });
        }
        throw new Error('Concurrent cloud update detected. Retrying safely.');
      }
      savedRowId = updatedRow.id;
    } else {
      try {
        const inserted = await transport.insertApplication(payload);
        savedRowId = inserted.id;
      } catch (insertErr) {
        const isUniqueViolation =
          (insertErr instanceof CloudOperationError && insertErr.code === '23505') ||
          (insertErr instanceof Error && insertErr.message.toLowerCase().includes('duplicate key'));
        if (isUniqueViolation && attemptDepth < 1) {
          // Another device inserted the initial row concurrently; re-fetch and merge safely.
          return syncApplicationWithCloud(recordWithDocs, {
            ...options,
            ignoreBackoff: true,
            attemptDepth: attemptDepth + 1,
          });
        }
        throw insertErr;
      }
    }

    // Store internal versioned snapshot in cloud — fail sync cleanly if snapshot persistence fails
    if (!savedRowId) {
      throw new Error('Missing cloud application identifier for snapshot persistence.');
    }
    await transport.insertSnapshot({
      user_id: userId,
      application_id: savedRowId,
      version: nextCloudVersion,
      device_id: recordWithDocs.deviceId,
      state_payload: payload.state_payload,
    });

    // Only reach here AFTER server confirmed both primary row and snapshot persistence.
    // Commit safely without clobbering any newer local edits typed while this request was in flight.
    const finalCandidate: ApplicationStateRecord = {
      ...recordWithDocs,
      cloudVersion: nextCloudVersion,
      baseVersion: nextCloudVersion,
      localVersion: Math.max(syncedLocalVersion, nextCloudVersion),
      lastOperationId: operationId,
      lastSyncedAt: nowIso,
      hasUnsyncedChanges: false,
      baseFormData: deepClone(recordWithDocs.formData),
    };

    const commitResult = await commitCloudSyncSafely({
      syncedLocalVersion,
      syncedCandidate: finalCandidate,
      syncedFormData: recordWithDocs.formData,
      nextCloudVersion,
      lastSyncedAt: nowIso,
      inMemoryLatest: getScopedLatestInMemory(),
      createInternalSnapshot: true,
    });

    // Run queued Storage deletions ONLY AFTER the updated database row is confirmed persisted
    const cleanupRes = await processPendingDocumentCleanups(
      userId,
      commitResult.record.formData.documents,
      transport
    );
    if (cleanupRes.failedCount > 0) {
      throw new Error(
        cleanupRes.firstError ?? 'Failed to remove obsolete documents from cloud storage.'
      );
    }

    if (currentOp && currentOp.targetLocalVersion <= syncedLocalVersion) {
      await removeSyncOperation(userId, currentOp.operationId);
    }

    if (commitResult.hadNewerLocalEdits) {
      await queueLocalStateForSync(commitResult.record);
    }

    return {
      status: 'synced',
      updatedRecord: commitResult.record,
      hasPendingNewerEdits: commitResult.hadNewerLocalEdits,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Synchronization failed';
    const errorKind = classifySupabaseError(err);
    if (currentOp) {
      const attempts = currentOp.attempts + 1;
      const backoffMs = Math.min(60_000, 2_000 * Math.pow(2, attempts - 1));
      await updateSyncOperation(userId, currentOp.operationId, {
        status: 'failed',
        attempts,
        lastError: message,
        nextRetryAt: new Date(Date.now() + backoffMs).toISOString(),
      });
    }
    if (errorKind === 'auth') {
      return {
        status: 'unauthenticated',
        errorMessage: message,
        errorKind: 'auth',
      };
    }
    return { status: 'error', errorMessage: message, errorKind };
  }
}
