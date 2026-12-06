import { create } from 'zustand';
import {
  type CloudSyncTransport,
  fetchAndCacheCloudDocument,
  getCurrentAuthUser,
  processPendingDocumentCleanups,
  queueLocalStateForSync,
  resendConfirmationEmail,
  signInWithEmail,
  signOutAccount,
  signUpWithEmail,
  syncApplicationWithCloud,
} from '../services/cloudSyncService';
import {
  analyzeAndMergeFormStates,
  applyConflictResolutions,
} from '../services/conflictResolutionService';
import {
  type DeviceRegistrationResult,
  type DeviceServiceTransport,
  registerAndLoadDevices,
  revokeDeviceSession,
} from '../services/deviceService';
import {
  LOCAL_APPLICATION_ID,
  clearAllLocalApplicationData,
  deleteLocalDocument,
  enqueueDocumentCleanup,
  getApplicationStorageId,
  getPendingDocumentCleanups,
  getUnresolvedConflicts,
  markConflictResolved,
  mergeUploadedDocumentsMetadata,
  saveApplicationState,
  saveLocalDocument,
} from '../services/localPersistenceService';
import { restoreLatestApplicationState } from '../services/recoveryService';
import { stateCaptureService } from '../services/stateCaptureService';
import { isSupabaseConfigured } from '../services/supabaseClient';
import type {
  ApplicationFormData,
  ApplicationStateRecord,
  AuthStatus,
  AuthUser,
  CloudErrorKind,
  ConflictRecord,
  DeviceInfo,
  DocumentCategory,
  DocumentMetadata,
  EducationDetails,
  FieldConflict,
  LocalDocumentRecord,
  PersonalDetails,
  ProjectItem,
  SectionId,
  SimpleSyncIndicator,
  SkillCategory,
  SkillItem,
  SyncStateDetail,
} from '../types/application';
import { evaluateApplicationCompletion } from '../utils/completion';
import { getOrCreateDeviceId } from '../utils/device';
import { createId, deepClone } from '../utils/format';

const REVOKED_DEVICE_MESSAGE =
  'This device session was revoked from another device. Please sign in again to resume syncing across devices.';
const EXPIRED_SESSION_MESSAGE =
  'Your cloud sign-in session expired. Your work remains safely saved on this device—please sign in again to resume syncing across devices.';

interface ApplicationStoreState {
  isAuthInitialized: boolean;
  authStatus: AuthStatus;
  isHydrating: boolean;
  isHydrated: boolean;
  hydrationError: string | null;

  record: ApplicationStateRecord | null;
  localDocuments: Record<string, LocalDocumentRecord>;
  isOnline: boolean;
  syncIndicator: SimpleSyncIndicator;
  syncDetail: SyncStateDetail;
  syncError: string | null;
  syncErrorKind: CloudErrorKind | null;
  needsCloudRecovery: boolean;

  authUser: AuthUser | null;
  authNotice: string | null;
  isDeviceRevoked: boolean;
  unresolvedConflicts: ConflictRecord[];
  devices: DeviceInfo[];
  isLoadingDevices: boolean;
  deviceError: string | null;

  // Lifecycle & hydration
  initializePortal: (options?: {
    force?: boolean;
    preserveAuthNotice?: boolean;
    transport?: CloudSyncTransport;
    deviceTransport?: DeviceServiceTransport;
    authUserOverride?: AuthUser | null;
  }) => Promise<void>;
  handleAuthStateChange: (
    event: string,
    nextUserId: string | null,
    sessionUser?: AuthUser | null
  ) => Promise<void>;
  clearAuthNotice: () => void;
  setOnlineStatus: (online: boolean) => void;
  triggerBackgroundSync: (options?: {
    ignoreBackoff?: boolean;
    transport?: CloudSyncTransport;
    deviceTransport?: DeviceServiceTransport;
  }) => Promise<void>;
  flushPendingCapture: () => Promise<void>;

  // Form field updates
  updatePersonalField: <K extends keyof PersonalDetails>(
    field: K,
    value: PersonalDetails[K]
  ) => void;
  updateEducationField: <K extends keyof EducationDetails>(
    field: K,
    value: EducationDetails[K]
  ) => void;
  addSkill: (name: string, category: SkillCategory) => void;
  removeSkill: (skillId: string) => void;
  addProject: (project: Omit<ProjectItem, 'id'>) => void;
  updateProject: (projectId: string, patch: Partial<Omit<ProjectItem, 'id'>>) => void;
  removeProject: (projectId: string) => void;
  updateAchievements: (value: string) => void;
  attachDocument: (
    category: DocumentCategory,
    file: File
  ) => Promise<{ ok: boolean; error?: string }>;
  removeDocument: (documentId: string) => Promise<void>;
  hydrateDocumentBlob: (
    doc: DocumentMetadata,
    transport?: CloudSyncTransport
  ) => Promise<{ record: LocalDocumentRecord | null; blob: Blob | null; error: string | null }>;

  // Working context
  setCurrentSection: (section: SectionId) => void;
  captureScrollPosition: (section: SectionId, scrollY: number) => void;
  setLastActiveField: (fieldId: string | null) => void;
  submitApplication: () => Promise<{ ok: boolean; error?: string }>;

  // Conflict resolution
  resolveConflict: (
    conflictId: string,
    resolutions: FieldConflict[]
  ) => Promise<{ ok: boolean; error?: string }>;

  // Auth & Account
  signIn: (
    email: string,
    password: string
  ) => Promise<{ ok: boolean; emailNotConfirmed?: boolean; error?: string }>;
  signUp: (
    email: string,
    password: string,
    fullName: string
  ) => Promise<{
    ok: boolean;
    needsConfirmation?: boolean;
    existingAccount?: boolean;
    error?: string;
  }>;
  resendConfirmation: (email: string) => Promise<{ ok: boolean; error?: string }>;
  signOut: () => Promise<void>;

  // Devices & Settings
  refreshDevices: (
    transport?: DeviceServiceTransport,
    options?: { allowDuringInit?: boolean }
  ) => Promise<DeviceRegistrationResult>;
  revokeDevice: (deviceId: string) => Promise<{ ok: boolean; error?: string }>;
  clearLocalData: () => Promise<void>;
}

let syncInFlight = false;
let syncPendingAfterInFlight = false;
let syncScheduledTimer: ReturnType<typeof setTimeout> | null = null;
let initInFlightPromise: Promise<void> | null = null;
let initPendingRerun = false;
let initPendingOptions: {
  preserveAuthNotice?: boolean;
  transport?: CloudSyncTransport;
  deviceTransport?: DeviceServiceTransport;
  authUserOverride?: AuthUser | null;
} | null = null;
let isAuthActionInProgress = false;

// Monotonic counter incremented on every sign-in, sign-out, account switch, or session invalidation.
// Prevents stale async responses from an earlier user session from ever overwriting the active user's store.
let sessionEpoch = 0;

function bumpSessionEpoch(): number {
  sessionEpoch += 1;
  return sessionEpoch;
}

function isRecordOwnedByUser(
  record: ApplicationStateRecord | null,
  authUser: AuthUser | null
): boolean {
  if (!record) return false;
  if (authUser) {
    return record.userId === authUser.id && record.id === getApplicationStorageId(authUser.id);
  }
  return !isSupabaseConfigured && record.userId === null && record.id === LOCAL_APPLICATION_ID;
}

function computeSimpleIndicator(
  isOnline: boolean,
  detail: SyncStateDetail,
  isAuthenticated = false
): SimpleSyncIndicator {
  if (!isOnline) return 'Offline';
  if (detail === 'saving') return 'Saving...';
  if (detail === 'syncing') return 'Syncing';
  if (detail === 'error') return 'Sync error';
  if (
    isAuthenticated &&
    (detail === 'sync_pending' || detail === 'saved_locally' || detail === 'conflict')
  ) {
    return 'Saved locally';
  }
  return 'Saved';
}

function indexDocuments(
  docs: LocalDocumentRecord[]
): Record<string, LocalDocumentRecord> {
  const map: Record<string, LocalDocumentRecord> = {};
  for (const doc of docs) {
    map[doc.id] = doc;
  }
  return map;
}

function clearScheduledCloudSync(): void {
  if (syncScheduledTimer) {
    clearTimeout(syncScheduledTimer);
    syncScheduledTimer = null;
  }
}

function formatStoragePersistenceError(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (
    name === 'QuotaExceededError' ||
    /quota|storage full|disk full/i.test(msg)
  ) {
    return 'Browser storage space is full. Remove a large document or free browser storage and try again.';
  }
  return msg || 'Unable to save application changes to browser storage.';
}

export const useApplicationStore = create<ApplicationStoreState>((set, get) => {
  stateCaptureService.setErrorHandler((err) => {
    const state = get();
    const message = formatStoragePersistenceError(err);
    set({
      syncDetail: 'error',
      syncError: message,
      syncErrorKind: 'unknown',
      syncIndicator: computeSimpleIndicator(
        state.isOnline,
        'error',
        Boolean(state.authUser && isSupabaseConfigured)
      ),
    });
  });

  const scheduleCloudSync = (
    delayMs = 900,
    syncOptions?: {
      transport?: CloudSyncTransport;
      deviceTransport?: DeviceServiceTransport;
    }
  ) => {
    const state = get();
    if (
      state.isDeviceRevoked ||
      !isSupabaseConfigured ||
      !state.authUser ||
      !state.isOnline ||
      !isRecordOwnedByUser(state.record, state.authUser)
    ) {
      return;
    }
    if (syncInFlight) {
      syncPendingAfterInFlight = true;
      return;
    }
    const scheduledEpoch = sessionEpoch;
    clearScheduledCloudSync();
    syncScheduledTimer = setTimeout(() => {
      syncScheduledTimer = null;
      if (scheduledEpoch !== sessionEpoch) return;
      void get().triggerBackgroundSync(syncOptions);
    }, delayMs);
  };

  const resetInMemoryWorkspace = (overrides?: Partial<ApplicationStoreState>) => {
    set((prev) => ({
      record: null,
      localDocuments: {},
      unresolvedConflicts: [],
      devices: [],
      deviceError: null,
      isLoadingDevices: false,
      syncError: null,
      syncErrorKind: null,
      needsCloudRecovery: false,
      syncDetail: isSupabaseConfigured ? 'saved_locally' : 'local_only',
      syncIndicator: computeSimpleIndicator(prev.isOnline, 'saved_locally', false),
      ...overrides,
    }));
  };

  const handleRevokedDeviceSession = async (options?: {
    insideInit?: boolean;
    transport?: CloudSyncTransport;
    deviceTransport?: DeviceServiceTransport;
  }) => {
    clearScheduledCloudSync();
    syncPendingAfterInFlight = false;
    set({ isDeviceRevoked: true });

    const wasAuthInProgress = isAuthActionInProgress;
    isAuthActionInProgress = true;
    try {
      await stateCaptureService.flushNow();
      stateCaptureService.cancelAll();
      bumpSessionEpoch();
      await signOutAccount();
      resetInMemoryWorkspace({
        authUser: null,
        authStatus: 'unauthenticated',
        authNotice: REVOKED_DEVICE_MESSAGE,
        isDeviceRevoked: true,
        isHydrating: false,
        isHydrated: true,
        isAuthInitialized: true,
      });
    } finally {
      isAuthActionInProgress = wasAuthInProgress;
    }

    if (!isSupabaseConfigured) {
      if (options?.insideInit) {
        await runInitializePortalOnce({
          preserveAuthNotice: true,
          transport: options.transport,
          deviceTransport: options.deviceTransport,
          authUserOverride: null,
        });
      } else {
        await get().initializePortal({
          force: true,
          preserveAuthNotice: true,
          transport: options?.transport,
          deviceTransport: options?.deviceTransport,
          authUserOverride: null,
        });
      }
    }
  };

  const handleExpiredAuthSession = async (reason?: string) => {
    clearScheduledCloudSync();
    syncPendingAfterInFlight = false;

    const wasAuthInProgress = isAuthActionInProgress;
    isAuthActionInProgress = true;
    try {
      await stateCaptureService.flushNow();
      stateCaptureService.cancelAll();
      bumpSessionEpoch();
      await signOutAccount();
      set((prev) => ({
        authUser: null,
        authStatus: 'unauthenticated',
        record: null,
        localDocuments: {},
        unresolvedConflicts: [],
        devices: [],
        deviceError: null,
        authNotice: EXPIRED_SESSION_MESSAGE,
        syncDetail: 'error',
        syncError: reason ?? EXPIRED_SESSION_MESSAGE,
        syncErrorKind: 'auth',
        needsCloudRecovery: true,
        syncIndicator: computeSimpleIndicator(prev.isOnline, 'error', false),
        isHydrating: false,
        isHydrated: true,
        isAuthInitialized: true,
      }));
    } finally {
      isAuthActionInProgress = wasAuthInProgress;
    }
  };

  const queueAndScheduleAfterSave = async (
    saved: ApplicationStateRecord,
    options?: { updateIndicator?: boolean; expectedEpoch?: number }
  ) => {
    if (options?.expectedEpoch !== undefined && options.expectedEpoch !== sessionEpoch) {
      return;
    }
    const state = get();
    const user = state.authUser;
    if (!isRecordOwnedByUser(saved, user)) {
      return;
    }

    const latestOnline = state.isOnline;
    const isAuthenticated = Boolean(user && isSupabaseConfigured);
    if (user && isSupabaseConfigured && !state.isDeviceRevoked) {
      await queueLocalStateForSync(saved);
      if (options?.expectedEpoch !== undefined && options.expectedEpoch !== sessionEpoch) {
        return;
      }
      const nextDetail: SyncStateDetail = latestOnline ? 'sync_pending' : 'saved_locally';
      if (options?.updateIndicator !== false) {
        set({
          syncDetail: nextDetail,
          syncIndicator: computeSimpleIndicator(latestOnline, nextDetail, isAuthenticated),
        });
      } else if (get().syncDetail !== 'saving' && get().syncDetail !== 'syncing') {
        set({
          syncDetail: nextDetail,
          syncIndicator: computeSimpleIndicator(latestOnline, nextDetail, isAuthenticated),
        });
      }
      if (latestOnline) {
        scheduleCloudSync();
      }
    } else if (options?.updateIndicator !== false) {
      set({
        syncDetail: 'saved_locally',
        syncIndicator: computeSimpleIndicator(latestOnline, 'saved_locally', false),
      });
    }
  };

  const applyFormMutation = (
    mutator: (draft: ApplicationFormData) => void,
    options?: { immediate?: boolean; createInternalSnapshot?: boolean }
  ) => {
    const state = get();
    const current = state.record;
    if (!current || !isRecordOwnedByUser(current, state.authUser)) return;
    if (current.workingContext.workflowStatus === 'submitted') return;

    const mutationEpoch = sessionEpoch;
    const nextFormData = deepClone(current.formData);
    mutator(nextFormData);

    const completion = evaluateApplicationCompletion(nextFormData);
    const nowIso = new Date().toISOString();

    const updatedRecord: ApplicationStateRecord = {
      ...current,
      localVersion: current.localVersion + 1,
      lastEditedAt: nowIso,
      hasUnsyncedChanges: true,
      formData: nextFormData,
      workingContext: {
        ...current.workingContext,
        completionPercentage: completion.overallPercentage,
      },
    };

    const online = state.isOnline;
    set({
      record: updatedRecord,
      syncDetail: 'saving',
      syncIndicator: computeSimpleIndicator(online, 'saving', Boolean(state.authUser)),
    });

    stateCaptureService.scheduleSave(
      updatedRecord,
      async (saved) => {
        await queueAndScheduleAfterSave(saved, {
          updateIndicator: true,
          expectedEpoch: mutationEpoch,
        });
      },
      options
    );
  };

  const runInitializePortalOnce = async (options?: {
    preserveAuthNotice?: boolean;
    transport?: CloudSyncTransport;
    deviceTransport?: DeviceServiceTransport;
    authUserOverride?: AuthUser | null;
  }): Promise<void> => {
    const initEpoch = bumpSessionEpoch();
    const isStillCurrent = () => initEpoch === sessionEpoch;

    set((prev) => ({
      isHydrating: true,
      hydrationError: null,
      authNotice: options?.preserveAuthNotice ? prev.authNotice : prev.authNotice,
    }));

    try {
      const authUser =
        options && 'authUserOverride' in options
          ? (options.authUserOverride ?? null)
          : await getCurrentAuthUser();

      if (!isStillCurrent()) return;

      const prevRecord = get().record;
      const expectedTargetId = authUser ? getApplicationStorageId(authUser.id) : null;

      // Immediately purge any stale in-memory data belonging to a different user before hydrating
      if (
        prevRecord &&
        (!authUser || prevRecord.userId !== authUser.id || prevRecord.id !== expectedTargetId)
      ) {
        stateCaptureService.cancelAll();
        clearScheduledCloudSync();
        resetInMemoryWorkspace();
      }

      const online = typeof navigator === 'undefined' ? true : navigator.onLine;

      // When Supabase Auth is configured and no user is signed in, never load `draft:local`
      // into memory—keep the store strictly empty and unauthenticated.
      const effectiveCloudConfigured = options?.transport
        ? options.transport.isConfigured()
        : isSupabaseConfigured;

      if (!authUser && effectiveCloudConfigured) {
        clearScheduledCloudSync();
        set((prev) => ({
          authUser: null,
          authStatus: 'unauthenticated',
          authNotice: options?.preserveAuthNotice ? prev.authNotice : prev.authNotice,
          record: null,
          localDocuments: {},
          unresolvedConflicts: [],
          devices: [],
          deviceError: null,
          isOnline: online,
          syncDetail: 'saved_locally',
          syncError: null,
          syncErrorKind: null,
          needsCloudRecovery: false,
          syncIndicator: computeSimpleIndicator(online, 'saved_locally', false),
          isHydrating: false,
          isHydrated: true,
          isAuthInitialized: true,
        }));
        return;
      }

      if (authUser) {
        set({
          authUser,
          authStatus: 'authenticated',
          isDeviceRevoked: false,
        });
      }
      clearScheduledCloudSync();

      const restored = await restoreLatestApplicationState(authUser, {
        transport: options?.transport,
        isSessionStillCurrent: isStillCurrent,
      });

      if (!isStillCurrent() || restored.aborted) {
        return;
      }

      if (authUser && restored.deviceRevoked) {
        await handleRevokedDeviceSession({
          insideInit: true,
          transport: options?.transport,
          deviceTransport: options?.deviceTransport,
        });
        return;
      }

      if (authUser && restored.cloudRecoveryError && restored.cloudRecoveryErrorKind === 'auth') {
        const wasAuthInProgress = isAuthActionInProgress;
        isAuthActionInProgress = true;
        try {
          await signOutAccount();
        } finally {
          isAuthActionInProgress = wasAuthInProgress;
        }
        if (!isStillCurrent()) return;
        set({
          authUser: null,
          authStatus: 'unauthenticated',
          authNotice: EXPIRED_SESSION_MESSAGE,
          devices: [],
          record: null,
          localDocuments: {},
          unresolvedConflicts: [],
          isOnline: online,
          syncDetail: 'error',
          syncError: restored.cloudRecoveryError,
          syncErrorKind: 'auth',
          needsCloudRecovery: true,
          syncIndicator: computeSimpleIndicator(online, 'error', false),
          isHydrating: false,
          isHydrated: true,
          isAuthInitialized: true,
        });
        return;
      }

      // Final ownership verification before committing hydrated state to Zustand
      if (
        authUser &&
        (restored.record.userId !== authUser.id ||
          restored.record.id !== getApplicationStorageId(authUser.id))
      ) {
        throw new Error('Application ownership verification failed during initialization.');
      }

      const hasCloudError = Boolean(authUser && restored.cloudRecoveryError);
      const detail: SyncStateDetail = restored.unresolvedConflicts.length > 0
        ? 'conflict'
        : hasCloudError
          ? 'error'
          : restored.didSyncWithCloud
            ? 'synced'
            : effectiveCloudConfigured && authUser && restored.record.hasUnsyncedChanges
              ? 'sync_pending'
              : 'saved_locally';

      const isAuthenticated = Boolean(authUser && effectiveCloudConfigured);

      set((prev) => ({
        authUser,
        authStatus: authUser ? 'authenticated' : 'unauthenticated',
        authNotice: authUser ? null : options?.preserveAuthNotice ? prev.authNotice : prev.authNotice,
        record: restored.record,
        localDocuments: indexDocuments(restored.localDocuments),
        unresolvedConflicts: restored.unresolvedConflicts,
        isOnline: online,
        syncDetail: detail,
        syncError: hasCloudError ? (restored.cloudRecoveryError ?? null) : null,
        syncErrorKind: hasCloudError ? (restored.cloudRecoveryErrorKind ?? 'unknown') : null,
        needsCloudRecovery: Boolean(
          authUser && !restored.didSyncWithCloud && (!online || hasCloudError)
        ),
        syncIndicator: computeSimpleIndicator(online, detail, isAuthenticated),
        isHydrating: false,
        isHydrated: true,
        isAuthInitialized: true,
      }));

      // Register device silently after auth and state hydration complete
      if (authUser && isStillCurrent()) {
        void get().refreshDevices(options?.deviceTransport, { allowDuringInit: true });
      }
    } catch (err) {
      if (!isStillCurrent()) return;
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to load your saved application state.';
      set((prev) => ({
        authStatus: prev.authUser ? 'authenticated' : 'unauthenticated',
        hydrationError: message,
        isHydrating: false,
        isHydrated: true,
        isAuthInitialized: true,
      }));
    }
  };

  return {
    isAuthInitialized: false,
    authStatus: 'initializing',
    isHydrating: true,
    isHydrated: false,
    hydrationError: null,

    record: null,
    localDocuments: {},
    isOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
    syncIndicator:
      typeof navigator !== 'undefined' && !navigator.onLine ? 'Offline' : 'Saved',
    syncDetail: isSupabaseConfigured ? 'saved_locally' : 'local_only',
    syncError: null,
    syncErrorKind: null,
    needsCloudRecovery: false,

    authUser: null,
    authNotice: null,
    isDeviceRevoked: false,
    unresolvedConflicts: [],
    devices: [],
    isLoadingDevices: false,
    deviceError: null,

    initializePortal: async (options) => {
      if (initInFlightPromise) {
        if (options?.force) {
          initPendingRerun = true;
          initPendingOptions = {
            preserveAuthNotice: options.preserveAuthNotice,
            transport: options.transport,
            deviceTransport: options.deviceTransport,
            ...('authUserOverride' in options
              ? { authUserOverride: options.authUserOverride }
              : {}),
          };
        }
        await initInFlightPromise;
        return;
      }

      const execute = async () => {
        try {
          await runInitializePortalOnce(options);
          while (initPendingRerun) {
            const nextOpts = initPendingOptions ?? {
              preserveAuthNotice: true,
              transport: options?.transport,
              deviceTransport: options?.deviceTransport,
            };
            initPendingRerun = false;
            initPendingOptions = null;
            await runInitializePortalOnce(nextOpts);
          }
        } finally {
          initInFlightPromise = null;
        }
      };

      initInFlightPromise = execute();
      await initInFlightPromise;
    },

    handleAuthStateChange: async (event, nextUserId, sessionUser) => {
      // Prevent duplicate concurrent initializePortal calls when signIn/signUp/signOut
      // is already orchestrating the transition in strict order.
      if (isAuthActionInProgress) {
        return;
      }

      const currentUserId = get().authUser?.id ?? null;

      if (event === 'SIGNED_OUT') {
        if (currentUserId !== null || get().record !== null) {
          await stateCaptureService.flushNow();
          stateCaptureService.cancelAll();
          clearScheduledCloudSync();
          syncPendingAfterInFlight = false;
          bumpSessionEpoch();
          resetInMemoryWorkspace({
            authUser: null,
            authStatus: 'unauthenticated',
            isHydrating: false,
            isHydrated: true,
            isAuthInitialized: true,
          });
          if (!isSupabaseConfigured) {
            await get().initializePortal({
              force: true,
              preserveAuthNotice: true,
              authUserOverride: null,
            });
          }
        }
        return;
      }

      if (
        (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'USER_UPDATED') &&
        nextUserId &&
        nextUserId !== currentUserId
      ) {
        await stateCaptureService.flushNow();
        stateCaptureService.cancelAll();
        clearScheduledCloudSync();
        syncPendingAfterInFlight = false;
        bumpSessionEpoch();
        resetInMemoryWorkspace({
          authUser: sessionUser ?? null,
          authStatus: 'authenticated',
          isHydrating: true,
        });
        await get().initializePortal({
          force: true,
          ...(sessionUser ? { authUserOverride: sessionUser } : {}),
        });
      }
    },

    clearAuthNotice: () => {
      set({ authNotice: null });
    },

    setOnlineStatus: (online) => {
      const state = get();
      const isAuthenticated = Boolean(state.authUser && isSupabaseConfigured);
      set({
        isOnline: online,
        syncIndicator: computeSimpleIndicator(online, state.syncDetail, isAuthenticated),
      });

      if (online && isSupabaseConfigured && state.authUser && !state.isDeviceRevoked) {
        void get().triggerBackgroundSync({ ignoreBackoff: true });
      }
    },

    triggerBackgroundSync: async (options) => {
      if (get().isDeviceRevoked) return;
      clearScheduledCloudSync();
      if (syncInFlight) {
        syncPendingAfterInFlight = true;
        return;
      }

      const state = get();
      const canUseTransport = options?.transport
        ? options.transport.isConfigured() && options.transport.isOnline()
        : isSupabaseConfigured && state.isOnline;

      if (
        !canUseTransport ||
        !state.authUser ||
        !state.record ||
        !isRecordOwnedByUser(state.record, state.authUser)
      ) {
        return;
      }
      if (state.unresolvedConflicts.length > 0) {
        return;
      }

      const syncEpoch = sessionEpoch;
      const syncUserId = state.authUser.id;
      const isStillCurrent = () =>
        syncEpoch === sessionEpoch && get().authUser?.id === syncUserId;

      syncInFlight = true;
      let needsFollowUpSync = false;

      set({
        syncDetail: 'syncing',
        syncIndicator: computeSimpleIndicator(true, 'syncing', true),
      });

      try {
        await stateCaptureService.flushNow();
        clearScheduledCloudSync();
        syncPendingAfterInFlight = false;

        if (!isStillCurrent()) return;

        const freshRecord = get().record;
        if (
          !freshRecord ||
          freshRecord.userId !== syncUserId ||
          freshRecord.id !== getApplicationStorageId(syncUserId)
        ) {
          return;
        }

        // If there are no unsynced state edits, still flush any queued offline document cleanups
        if (!freshRecord.hasUnsyncedChanges) {
          const queuedCleanups = await getPendingDocumentCleanups(syncUserId);
          if (!isStillCurrent()) return;
          if (queuedCleanups.length > 0) {
            const cleanupRes = await processPendingDocumentCleanups(
              syncUserId,
              freshRecord.formData.documents,
              options?.transport
            );
            if (!isStillCurrent()) return;
            if (cleanupRes.failedCount > 0) {
              set({
                syncDetail: 'error',
                syncError:
                  cleanupRes.firstError ??
                  'Failed to remove obsolete documents from cloud storage.',
                syncErrorKind: 'unknown',
                syncIndicator: computeSimpleIndicator(get().isOnline, 'error', true),
              });
              return;
            }
          }
        }

        const syncedLocalVersion = freshRecord.localVersion;
        const result = await syncApplicationWithCloud(freshRecord, {
          ignoreBackoff: options?.ignoreBackoff,
          transport: options?.transport,
          isSessionStillCurrent: isStillCurrent,
          getLatestLocalRecord: () => {
            if (!isStillCurrent()) return null;
            const candidate = get().record;
            return candidate && candidate.userId === syncUserId ? candidate : null;
          },
        });

        // Never apply a stale sync response if the active user changed while the request was in flight
        if (!isStillCurrent()) return;

        if (result.status === 'device_revoked') {
          await handleRevokedDeviceSession({
            transport: options?.transport,
            deviceTransport: options?.deviceTransport,
          });
          return;
        }

        if (result.status === 'unauthenticated') {
          await handleExpiredAuthSession(result.errorMessage);
          return;
        }

        if (result.status === 'synced' && result.updatedRecord) {
          if (
            result.updatedRecord.userId !== syncUserId ||
            result.updatedRecord.id !== getApplicationStorageId(syncUserId)
          ) {
            return;
          }

          const latestInStore = get().record;
          const hadInStoreNewerEdits = Boolean(
            latestInStore &&
              latestInStore.id === result.updatedRecord.id &&
              latestInStore.userId === syncUserId &&
              latestInStore.localVersion > syncedLocalVersion
          );

          if (hadInStoreNewerEdits && latestInStore) {
            // Never overwrite newer in-memory local edits with an older synchronized snapshot
            const mergedDocs = mergeUploadedDocumentsMetadata(
              latestInStore.formData.documents,
              result.updatedRecord.baseFormData?.documents ??
                result.updatedRecord.formData.documents
            );
            const preservedRecord: ApplicationStateRecord = {
              ...latestInStore,
              cloudVersion: result.updatedRecord.cloudVersion,
              baseVersion: result.updatedRecord.baseVersion,
              localVersion: Math.max(
                latestInStore.localVersion,
                result.updatedRecord.cloudVersion + 1
              ),
              lastSyncedAt: result.updatedRecord.lastSyncedAt,
              hasUnsyncedChanges: true,
              formData: {
                ...latestInStore.formData,
                documents: mergedDocs,
              },
              baseFormData: result.updatedRecord.baseFormData
                ? deepClone(result.updatedRecord.baseFormData)
                : latestInStore.baseFormData,
            };
            await saveApplicationState(preservedRecord);
            await queueLocalStateForSync(preservedRecord);
            if (!isStillCurrent()) return;
            needsFollowUpSync = true;
            set({
              record: preservedRecord,
              syncDetail: 'sync_pending',
              syncError: null,
              syncErrorKind: null,
              needsCloudRecovery: false,
              syncIndicator: computeSimpleIndicator(get().isOnline, 'sync_pending', true),
            });
          } else if (result.hasPendingNewerEdits) {
            needsFollowUpSync = true;
            set({
              record: result.updatedRecord,
              syncDetail: 'sync_pending',
              syncError: null,
              syncErrorKind: null,
              needsCloudRecovery: false,
              syncIndicator: computeSimpleIndicator(get().isOnline, 'sync_pending', true),
            });
          } else {
            set({ record: result.updatedRecord, needsCloudRecovery: false });
            const deviceRes = await get().refreshDevices(options?.deviceTransport, {
              allowDuringInit: true,
            });
            if (!isStillCurrent()) return;
            if (deviceRes.currentDeviceRevoked) {
              return;
            }
            if (deviceRes.errorKind === 'auth') {
              return;
            }
            if (deviceRes.error) {
              set({
                syncDetail: 'error',
                syncError: deviceRes.error,
                syncErrorKind: deviceRes.errorKind ?? 'unknown',
                syncIndicator: computeSimpleIndicator(get().isOnline, 'error', true),
              });
            } else {
              set({
                syncDetail: 'synced',
                syncError: null,
                syncErrorKind: null,
                syncIndicator: computeSimpleIndicator(get().isOnline, 'synced', true),
              });
            }
          }
        } else if (result.status === 'conflict' && result.conflict) {
          const conflicts = await getUnresolvedConflicts(freshRecord.id, syncUserId);
          if (!isStillCurrent()) return;
          set({
            unresolvedConflicts: conflicts,
            syncDetail: 'conflict',
            syncError: null,
            syncErrorKind: null,
            syncIndicator: computeSimpleIndicator(get().isOnline, 'conflict', true),
          });
        } else if (result.status === 'offline') {
          set({
            isOnline: false,
            syncDetail: 'saved_locally',
            syncError: null,
            syncErrorKind: null,
            syncIndicator: 'Offline',
          });
        } else if (result.status === 'deferred') {
          set({
            syncDetail: 'sync_pending',
            syncIndicator: computeSimpleIndicator(get().isOnline, 'sync_pending', true),
          });
        } else if (result.status === 'error') {
          set({
            syncDetail: 'error',
            syncError: result.errorMessage ?? 'Unable to synchronize with cloud.',
            syncErrorKind: result.errorKind ?? 'unknown',
            syncIndicator: computeSimpleIndicator(get().isOnline, 'error', true),
          });
        }
      } finally {
        syncInFlight = false;
        if (
          (needsFollowUpSync || syncPendingAfterInFlight) &&
          isStillCurrent() &&
          !get().isDeviceRevoked &&
          get().authUser
        ) {
          syncPendingAfterInFlight = false;
          scheduleCloudSync(150, {
            transport: options?.transport,
            deviceTransport: options?.deviceTransport,
          });
        }
      }
    },

    flushPendingCapture: async () => {
      await stateCaptureService.flushNow();
    },

    updatePersonalField: (field, value) => {
      applyFormMutation((draft) => {
        draft.personal[field] = value;
      });
    },

    updateEducationField: (field, value) => {
      applyFormMutation((draft) => {
        draft.education[field] = value;
      });
    },

    addSkill: (name, category) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      applyFormMutation(
        (draft) => {
          const exists = draft.skillsAndProjects.skills.some(
            (s) =>
              s.category === category &&
              s.name.toLowerCase() === trimmed.toLowerCase()
          );
          if (!exists) {
            const item: SkillItem = {
              id: createId('skill'),
              name: trimmed,
              category,
            };
            draft.skillsAndProjects.skills.push(item);
          }
        },
        { immediate: true }
      );
    },

    removeSkill: (skillId) => {
      applyFormMutation(
        (draft) => {
          draft.skillsAndProjects.skills = draft.skillsAndProjects.skills.filter(
            (s) => s.id !== skillId
          );
        },
        { immediate: true }
      );
    },

    addProject: (project) => {
      applyFormMutation(
        (draft) => {
          draft.skillsAndProjects.projects.push({
            id: createId('proj'),
            ...project,
          });
        },
        { immediate: true, createInternalSnapshot: true }
      );
    },

    updateProject: (projectId, patch) => {
      applyFormMutation((draft) => {
        draft.skillsAndProjects.projects = draft.skillsAndProjects.projects.map(
          (proj) => (proj.id === projectId ? { ...proj, ...patch } : proj)
        );
      });
    },

    removeProject: (projectId) => {
      applyFormMutation(
        (draft) => {
          draft.skillsAndProjects.projects = draft.skillsAndProjects.projects.filter(
            (p) => p.id !== projectId
          );
        },
        { immediate: true }
      );
    },

    updateAchievements: (value) => {
      applyFormMutation((draft) => {
        draft.skillsAndProjects.achievements = value;
      });
    },

    attachDocument: async (category, file) => {
      const state = get();
      const current = state.record;
      if (!current || !isRecordOwnedByUser(current, state.authUser)) {
        return { ok: false, error: 'Application state not loaded.' };
      }
      if (current.workingContext.workflowStatus === 'submitted') {
        return { ok: false, error: 'Submitted applications cannot be modified.' };
      }

      const opEpoch = sessionEpoch;
      const online = state.isOnline;
      set({
        syncDetail: 'saving',
        syncIndicator: computeSimpleIndicator(online, 'saving', Boolean(state.authUser)),
      });

      let savedDoc: LocalDocumentRecord;
      try {
        savedDoc = await saveLocalDocument(current.id, category, file);
      } catch (err) {
        const message = formatStoragePersistenceError(err);
        if (opEpoch === sessionEpoch) {
          set({
            syncDetail: 'error',
            syncError: message,
            syncErrorKind: 'unknown',
            syncIndicator: computeSimpleIndicator(
              get().isOnline,
              'error',
              Boolean(get().authUser && isSupabaseConfigured)
            ),
          });
        }
        return { ok: false, error: message };
      }

      if (opEpoch !== sessionEpoch || get().record?.id !== current.id) {
        await deleteLocalDocument(savedDoc.id, current.id).catch(() => undefined);
        return { ok: false, error: 'Session changed while saving file.' };
      }

      const { fileBlob: _blob, applicationId: _appId, userId: _uid, ...metadata } = savedDoc;

      // Single-slot categories replace previous file cleanly and queue obsolete cloud object cleanup
      const singleSlot = category === 'profile_photo' || category === 'resume';
      const replacedDocs: DocumentMetadata[] = singleSlot
        ? current.formData.documents.filter((d) => d.category === category)
        : [];

      const nextDocsMap = { ...get().localDocuments, [savedDoc.id]: savedDoc };

      if (current.userId) {
        for (const oldDoc of replacedDocs) {
          if (oldDoc.storagePath) {
            await enqueueDocumentCleanup({
              applicationId: current.id,
              userId: current.userId,
              storagePath: oldDoc.storagePath,
            });
          }
        }
      }

      if (opEpoch !== sessionEpoch || get().record?.id !== current.id) {
        return { ok: false, error: 'Session changed while saving file.' };
      }

      applyFormMutation(
        (draft) => {
          if (singleSlot) {
            draft.documents = draft.documents.filter((d) => d.category !== category);
          }
          draft.documents.push(metadata);
        },
        { immediate: true, createInternalSnapshot: true }
      );

      for (const oldDoc of replacedDocs) {
        await deleteLocalDocument(oldDoc.id, current.id);
        delete nextDocsMap[oldDoc.id];
      }

      if (opEpoch === sessionEpoch && get().record?.id === current.id) {
        set({ localDocuments: nextDocsMap });
      }
      return { ok: true };
    },

    removeDocument: async (documentId) => {
      const state = get();
      const current = state.record;
      if (!current || !isRecordOwnedByUser(current, state.authUser)) return;
      if (current.workingContext.workflowStatus === 'submitted') return;

      const opEpoch = sessionEpoch;
      const targetDoc =
        current.formData.documents.find((d) => d.id === documentId) ??
        state.localDocuments[documentId];

      if (targetDoc?.storagePath && current.userId) {
        await enqueueDocumentCleanup({
          applicationId: current.id,
          userId: current.userId,
          storagePath: targetDoc.storagePath,
        });
      }

      await deleteLocalDocument(documentId, current.id);
      if (opEpoch !== sessionEpoch || get().record?.id !== current.id) return;

      const nextDocsMap = { ...get().localDocuments };
      delete nextDocsMap[documentId];
      set({ localDocuments: nextDocsMap });

      applyFormMutation(
        (draft) => {
          draft.documents = draft.documents.filter((d) => d.id !== documentId);
        },
        { immediate: true }
      );
    },

    hydrateDocumentBlob: async (doc, transport) => {
      const state = get();
      if (!state.record || !state.authUser || !isRecordOwnedByUser(state.record, state.authUser)) {
        return { record: null, blob: null, error: 'Authentication required to download file.' };
      }

      const existing = state.localDocuments[doc.id];
      if (existing?.fileBlob && existing.applicationId === state.record.id) {
        return { record: existing, blob: existing.fileBlob, error: null };
      }

      const opEpoch = sessionEpoch;
      const appId = state.record.id;
      const userId = state.authUser.id;

      const res = await fetchAndCacheCloudDocument(appId, userId, doc, transport);

      if (res.record && opEpoch === sessionEpoch && get().record?.id === appId) {
        set((prev) => ({
          localDocuments: {
            ...prev.localDocuments,
            [res.record!.id]: res.record!,
          },
        }));
      }

      return res;
    },

    setCurrentSection: (section) => {
      const state = get();
      const current = state.record;
      if (!current || !isRecordOwnedByUser(current, state.authUser)) return;
      if (current.workingContext.currentSection === section) return;

      const targetScroll = current.workingContext.sectionScrollPositions[section] ?? 0;

      // Once submitted, allow read-only navigation between sections in memory only
      // without mutating localVersion, dirty state, or triggering locked cloud UPDATEs.
      if (current.workingContext.workflowStatus === 'submitted') {
        set({
          record: {
            ...current,
            workingContext: {
              ...current.workingContext,
              currentSection: section,
              scrollPosition: targetScroll,
              lastActiveField: null,
            },
          },
        });
        return;
      }

      const opEpoch = sessionEpoch;
      const updated: ApplicationStateRecord = {
        ...current,
        localVersion: current.localVersion + 1,
        lastEditedAt: new Date().toISOString(),
        hasUnsyncedChanges: true,
        workingContext: {
          ...current.workingContext,
          currentSection: section,
          scrollPosition: targetScroll,
          lastActiveField: null,
        },
      };

      set({ record: updated });
      stateCaptureService.scheduleSave(
        updated,
        async (saved) => {
          await queueAndScheduleAfterSave(saved, {
            updateIndicator: false,
            expectedEpoch: opEpoch,
          });
        },
        { immediate: true }
      );
    },

    captureScrollPosition: (section, scrollY) => {
      const state = get();
      const current = state.record;
      if (!current || !isRecordOwnedByUser(current, state.authUser)) return;
      if (current.workingContext.workflowStatus === 'submitted') return;
      const opEpoch = sessionEpoch;
      const expectedAppId = current.id;

      stateCaptureService.scheduleScrollCapture(
        () => {
          if (opEpoch !== sessionEpoch) return null;
          const rec = get().record;
          if (!rec || rec.id !== expectedAppId || rec.workingContext.workflowStatus === 'submitted') {
            return null;
          }
          return rec;
        },
        section,
        scrollY,
        async (saved) => {
          if (opEpoch !== sessionEpoch) return;
          const latest = get().record;
          if (
            !latest ||
            latest.id !== saved.id ||
            latest.userId !== saved.userId ||
            latest.workingContext.workflowStatus === 'submitted'
          ) {
            return;
          }

          const merged: ApplicationStateRecord = {
            ...latest,
            localVersion: Math.max(latest.localVersion, saved.localVersion),
            lastEditedAt: saved.lastEditedAt,
            hasUnsyncedChanges: true,
            workingContext: {
              ...latest.workingContext,
              scrollPosition:
                latest.workingContext.currentSection === section
                  ? saved.workingContext.scrollPosition
                  : latest.workingContext.scrollPosition,
              sectionScrollPositions: {
                ...latest.workingContext.sectionScrollPositions,
                [section]: saved.workingContext.sectionScrollPositions[section] ?? 0,
              },
            },
          };

          set({ record: merged });
          await queueAndScheduleAfterSave(merged, {
            updateIndicator: false,
            expectedEpoch: opEpoch,
          });
        }
      );
    },

    setLastActiveField: (fieldId) => {
      const state = get();
      const current = state.record;
      if (!current || !isRecordOwnedByUser(current, state.authUser)) return;
      if (current.workingContext.workflowStatus === 'submitted') return;
      if (current.workingContext.lastActiveField === fieldId) return;

      const opEpoch = sessionEpoch;
      const updated: ApplicationStateRecord = {
        ...current,
        localVersion: current.localVersion + 1,
        lastEditedAt: new Date().toISOString(),
        hasUnsyncedChanges: true,
        workingContext: {
          ...current.workingContext,
          lastActiveField: fieldId,
        },
      };
      set({ record: updated });
      stateCaptureService.scheduleSave(updated, async (saved) => {
        await queueAndScheduleAfterSave(saved, {
          updateIndicator: false,
          expectedEpoch: opEpoch,
        });
      });
    },

    submitApplication: async () => {
      const state = get();
      const current = state.record;
      if (!current || !isRecordOwnedByUser(current, state.authUser)) {
        return { ok: false, error: 'Application state not loaded.' };
      }

      if (current.workingContext.workflowStatus === 'submitted') {
        return { ok: false, error: 'This application has already been submitted.' };
      }

      const report = evaluateApplicationCompletion(current.formData);
      if (!report.isReadyToSubmit) {
        return {
          ok: false,
          error: 'Please complete all required sections before submitting your application.',
        };
      }

      const opEpoch = sessionEpoch;
      const nowIso = new Date().toISOString();
      const submittedRecord: ApplicationStateRecord = {
        ...current,
        localVersion: current.localVersion + 1,
        lastEditedAt: nowIso,
        hasUnsyncedChanges: true,
        workingContext: {
          ...current.workingContext,
          completionPercentage: 100,
          workflowStatus: 'submitted',
          submittedAt: nowIso,
        },
      };

      let saved: ApplicationStateRecord;
      try {
        saved = await saveApplicationState(submittedRecord, {
          createInternalSnapshot: true,
        });
      } catch (err) {
        return { ok: false, error: formatStoragePersistenceError(err) };
      }
      if (opEpoch !== sessionEpoch) return { ok: false, error: 'Session changed during submission.' };

      const isAuthenticated = Boolean(get().authUser && isSupabaseConfigured);
      const nextDetail: SyncStateDetail = isAuthenticated ? 'sync_pending' : 'saved_locally';
      set({
        record: saved,
        syncDetail: nextDetail,
        syncIndicator: computeSimpleIndicator(get().isOnline, nextDetail, isAuthenticated),
      });

      if (get().authUser && isSupabaseConfigured && !get().isDeviceRevoked) {
        await queueLocalStateForSync(saved);
        if (get().isOnline && opEpoch === sessionEpoch) {
          await get().triggerBackgroundSync();
        }
      }

      return { ok: true };
    },

    resolveConflict: async (conflictId, resolutions) => {
      const state = get();
      const current = state.record;
      const conflict = state.unresolvedConflicts.find((c) => c.id === conflictId);
      if (!current || !conflict || !isRecordOwnedByUser(current, state.authUser)) {
        return { ok: false, error: 'Conflict record not found.' };
      }

      const unanswered = resolutions.some((r) => r.resolution === null);
      if (unanswered) {
        return { ok: false, error: 'Choose which version to keep for each conflicting field.' };
      }

      const opEpoch = sessionEpoch;

      // First merge non-conflicting fields safely, then apply explicit user choices
      const baseAnalysis = analyzeAndMergeFormStates(
        current.baseFormData,
        conflict.localState,
        conflict.cloudState
      );
      const resolvedFormData = applyConflictResolutions(
        baseAnalysis.mergedData,
        resolutions
      );

      const completion = evaluateApplicationCompletion(resolvedFormData);
      const nowIso = new Date().toISOString();

      const updatedRecord: ApplicationStateRecord = {
        ...current,
        formData: resolvedFormData,
        baseVersion: conflict.cloudVersion,
        cloudVersion: conflict.cloudVersion,
        localVersion: Math.max(current.localVersion, conflict.cloudVersion) + 1,
        lastEditedAt: nowIso,
        hasUnsyncedChanges: true,
        workingContext: {
          ...current.workingContext,
          completionPercentage: completion.overallPercentage,
        },
      };

      await saveApplicationState(updatedRecord, { createInternalSnapshot: true });
      await markConflictResolved(conflictId, current.id);
      if (opEpoch !== sessionEpoch) return { ok: false, error: 'Session changed.' };

      const remaining = await getUnresolvedConflicts(current.id, current.userId);
      const isAuthenticated = Boolean(state.authUser && isSupabaseConfigured);
      const nextDetail: SyncStateDetail = remaining.length > 0 ? 'conflict' : 'sync_pending';
      set({
        record: updatedRecord,
        unresolvedConflicts: remaining,
        syncDetail: nextDetail,
        syncIndicator: computeSimpleIndicator(state.isOnline, nextDetail, isAuthenticated),
      });

      if (
        state.authUser &&
        isSupabaseConfigured &&
        remaining.length === 0 &&
        !get().isDeviceRevoked
      ) {
        await queueLocalStateForSync(updatedRecord);
        if (state.isOnline && opEpoch === sessionEpoch) {
          await get().triggerBackgroundSync();
        }
      }

      return { ok: true };
    },

    signIn: async (email, password) => {
      isAuthActionInProgress = true;
      try {
        await stateCaptureService.flushNow();
        stateCaptureService.cancelAll();
        clearScheduledCloudSync();
        syncPendingAfterInFlight = false;

        const res = await signInWithEmail(email, password);
        if (res.error || !res.user) {
          if (res.emailNotConfirmed) {
            set({ authStatus: 'email_unconfirmed', isAuthInitialized: true });
          }
          return {
            ok: false,
            emailNotConfirmed: res.emailNotConfirmed,
            error: res.error ?? 'Sign in failed.',
          };
        }

        // Purge any previous account's in-memory state immediately before hydrating the new account
        bumpSessionEpoch();
        resetInMemoryWorkspace({
          authUser: res.user,
          authStatus: 'authenticated',
          authNotice: null,
          isDeviceRevoked: false,
          isHydrating: true,
          isAuthInitialized: true,
        });

        await get().initializePortal({ force: true, authUserOverride: res.user });

        const afterState = get();
        if (!afterState.authUser || afterState.authUser.id !== res.user.id) {
          return {
            ok: false,
            error:
              afterState.authNotice ??
              'Unable to establish your application session. Please try logging in again.',
          };
        }

        return { ok: true };
      } catch (err) {
        set({ isHydrating: false, isAuthInitialized: true });
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to log in right now.',
        };
      } finally {
        isAuthActionInProgress = false;
      }
    },

    signUp: async (email, password, fullName) => {
      isAuthActionInProgress = true;
      try {
        await stateCaptureService.flushNow();
        stateCaptureService.cancelAll();
        clearScheduledCloudSync();
        syncPendingAfterInFlight = false;

        const res = await signUpWithEmail(email, password, fullName);
        if (res.error) {
          return {
            ok: false,
            existingAccount: res.existingAccount,
            error: res.error,
          };
        }

        if (res.needsConfirmation || !res.user) {
          set({
            authStatus: 'email_unconfirmed',
            isAuthInitialized: true,
            isHydrating: false,
          });
          return { ok: true, needsConfirmation: true };
        }

        bumpSessionEpoch();
        resetInMemoryWorkspace({
          authUser: res.user,
          authStatus: 'authenticated',
          authNotice: null,
          isDeviceRevoked: false,
          isHydrating: true,
          isAuthInitialized: true,
        });

        await get().initializePortal({ force: true, authUserOverride: res.user });
        return { ok: true, needsConfirmation: false };
      } catch (err) {
        set({ isHydrating: false, isAuthInitialized: true });
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to create your account right now.',
        };
      } finally {
        isAuthActionInProgress = false;
      }
    },

    resendConfirmation: async (email) => {
      const res = await resendConfirmationEmail(email);
      return res.ok ? { ok: true } : { ok: false, error: res.error ?? undefined };
    },

    signOut: async () => {
      isAuthActionInProgress = true;
      try {
        clearScheduledCloudSync();
        syncPendingAfterInFlight = false;
        await stateCaptureService.flushNow();
        stateCaptureService.cancelAll();
        bumpSessionEpoch();

        resetInMemoryWorkspace({
          authUser: null,
          authStatus: 'unauthenticated',
          authNotice: null,
          isDeviceRevoked: false,
          isHydrating: false,
          isHydrated: true,
          isAuthInitialized: true,
        });

        await signOutAccount();

        if (!isSupabaseConfigured) {
          await get().initializePortal({ force: true, authUserOverride: null });
        }
      } finally {
        isAuthActionInProgress = false;
      }
    },

    refreshDevices: async (transport, options) => {
      if (!options?.allowDuringInit && initInFlightPromise) {
        await initInFlightPromise;
      }

      const opEpoch = sessionEpoch;
      const targetUserId = get().authUser?.id ?? null;
      const lastSyncedAt = get().record?.lastSyncedAt ?? null;

      set({ isLoadingDevices: true, deviceError: null });
      const res = await registerAndLoadDevices(targetUserId, lastSyncedAt, transport);

      // Ignore stale device response if the user signed out or switched accounts mid-flight
      if (opEpoch !== sessionEpoch || (get().authUser?.id ?? null) !== targetUserId) {
        return res;
      }

      set({
        devices: res.devices,
        isLoadingDevices: false,
        deviceError: res.error,
      });

      if (res.currentDeviceRevoked && get().authUser) {
        await handleRevokedDeviceSession({ deviceTransport: transport });
      } else if (res.errorKind === 'auth' && get().authUser) {
        await handleExpiredAuthSession(res.error ?? undefined);
      }

      return res;
    },

    revokeDevice: async (deviceId) => {
      const targetUserId = get().authUser?.id ?? null;
      const opEpoch = sessionEpoch;
      const res = await revokeDeviceSession(targetUserId, deviceId);
      if (opEpoch !== sessionEpoch) return res;

      if (!res.ok) {
        if (res.errorKind === 'auth' && get().authUser) {
          await handleExpiredAuthSession(res.error);
        }
        return res;
      }
      const currentDeviceId = getOrCreateDeviceId();
      if (deviceId === currentDeviceId) {
        await get().signOut();
      } else {
        await get().refreshDevices();
      }
      return { ok: true };
    },

    clearLocalData: async () => {
      stateCaptureService.cancelAll();
      clearScheduledCloudSync();
      const deviceId = getOrCreateDeviceId();
      const currentUserId = get().authUser?.id ?? null;
      const fresh = await clearAllLocalApplicationData(currentUserId, deviceId);
      set({
        record: fresh,
        localDocuments: {},
        unresolvedConflicts: [],
        syncDetail: 'saved_locally',
        syncError: null,
        syncErrorKind: null,
        syncIndicator: computeSimpleIndicator(
          get().isOnline,
          'saved_locally',
          Boolean(currentUserId && isSupabaseConfigured)
        ),
      });
    },
  };
});
