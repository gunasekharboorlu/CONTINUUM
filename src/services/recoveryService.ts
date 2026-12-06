import type {
  ApplicationStateRecord,
  AuthUser,
  CloudErrorKind,
  ConflictRecord,
  LocalDocumentRecord,
} from '../types/application';
import { createInitialApplicationRecord } from '../types/application';
import { hasAnyUserEnteredData } from '../utils/completion';
import { getOrCreateDeviceId } from '../utils/device';
import { deepClone } from '../utils/format';
import {
  type CloudSyncTransport,
  buildDeterministicOperationId,
  defaultSupabaseTransport,
  fetchCloudApplication,
  queueLocalStateForSync,
  syncApplicationWithCloud,
} from './cloudSyncService';
import {
  analyzeAndMergeFormStates,
  buildConflictRecord,
} from './conflictResolutionService';
import {
  getApplicationStorageId,
  getPendingSyncOperations,
  getUnresolvedConflicts,
  listLocalDocuments,
  loadApplicationState,
  recoverStaleSyncOperations,
  removeSyncOperation,
  saveApplicationState,
  saveConflictRecord,
} from './localPersistenceService';
import { CloudOperationError, classifySupabaseError } from './supabaseClient';

export interface AutomaticRestorationResult {
  record: ApplicationStateRecord;
  localDocuments: LocalDocumentRecord[];
  unresolvedConflicts: ConflictRecord[];
  didSyncWithCloud: boolean;
  deviceRevoked?: boolean;
  aborted?: boolean;
  cloudRecoveryError?: string | null;
  cloudRecoveryErrorKind?: CloudErrorKind | null;
}

/**
 * Silent, automatic restoration engine.
 * Runs at startup and whenever authentication state changes, BEFORE the editable form is shown.
 * Enforces strict per-user workspace isolation: an authenticated user NEVER inherits
 * anonymous `draft:local` data or any other account's local/cloud state.
 */
export async function restoreLatestApplicationState(
  authUser: AuthUser | null,
  options?: {
    transport?: CloudSyncTransport;
    isSessionStillCurrent?: () => boolean;
  }
): Promise<AutomaticRestorationResult> {
  const transport = options?.transport ?? defaultSupabaseTransport;
  const isCurrent = options?.isSessionStillCurrent ?? (() => true);
  const deviceId = getOrCreateDeviceId();
  const ownerUserId = authUser?.id ?? null;
  const targetAppId = getApplicationStorageId(ownerUserId);

  if (ownerUserId) {
    await recoverStaleSyncOperations(targetAppId, ownerUserId);
  }

  let localRecord = await loadApplicationState(targetAppId, ownerUserId);

  // Strict user isolation: never migrate anonymous `draft:local` into an authenticated user's
  // workspace. A new user always starts with a clean empty application record unless they have
  // their own prior local/cloud state.
  if (!localRecord) {
    localRecord = createInitialApplicationRecord(targetAppId, ownerUserId, deviceId);
    if (!isCurrent()) {
      return {
        record: localRecord,
        localDocuments: [],
        unresolvedConflicts: [],
        didSyncWithCloud: false,
        aborted: true,
      };
    }
    await saveApplicationState(localRecord);
  }

  // Reconcile stored document metadata strictly for this applicationId + ownerUserId
  let localDocuments = await listLocalDocuments(targetAppId, ownerUserId);
  if (localDocuments.length > 0 && localRecord.formData.documents.length === 0) {
    localRecord = {
      ...localRecord,
      formData: {
        ...localRecord.formData,
        documents: localDocuments.map(
          ({ fileBlob: _blob, applicationId: _appId, userId: _uid, ...meta }) => meta
        ),
      },
    };
    if (!isCurrent()) {
      return {
        record: localRecord,
        localDocuments,
        unresolvedConflicts: [],
        didSyncWithCloud: false,
        aborted: true,
      };
    }
    await saveApplicationState(localRecord);
  }

  let unresolvedConflicts = await getUnresolvedConflicts(targetAppId, ownerUserId);
  let didSyncWithCloud = false;
  let deviceRevoked = false;
  let cloudRecoveryError: string | null = null;
  let cloudRecoveryErrorKind: CloudErrorKind | null = null;

  // Attempt silent cloud restoration/reconciliation when online + authenticated + cloud configured
  if (authUser && transport.isConfigured() && transport.isOnline()) {
    try {
      if (transport.checkDeviceRevoked) {
        const revokedCheck = await transport.checkDeviceRevoked(authUser.id, deviceId);
        if (!isCurrent()) {
          return {
            record: localRecord,
            localDocuments,
            unresolvedConflicts,
            didSyncWithCloud: false,
            aborted: true,
          };
        }
        if (revokedCheck.error) {
          cloudRecoveryError = revokedCheck.error;
          cloudRecoveryErrorKind =
            revokedCheck.errorKind ?? classifySupabaseError({ message: revokedCheck.error });
        } else if (revokedCheck.revoked) {
          return {
            record: localRecord,
            localDocuments,
            unresolvedConflicts,
            didSyncWithCloud: false,
            deviceRevoked: true,
            cloudRecoveryError: null,
            cloudRecoveryErrorKind: null,
          };
        }
      }

      if (!cloudRecoveryError) {
        const cloudRow = await fetchCloudApplication(authUser.id, transport);
        if (!isCurrent()) {
          return {
            record: localRecord,
            localDocuments,
            unresolvedConflicts,
            didSyncWithCloud: false,
            aborted: true,
          };
        }

        if (cloudRow) {
          // Strict defensive ownership guard: reject any cloud payload not belonging to authUser.id
          if (cloudRow.user_id !== authUser.id) {
            throw new CloudOperationError(
              'Cloud application ownership mismatch detected.',
              'auth'
            );
          }

          const pendingOps = await getPendingSyncOperations(targetAppId, authUser.id);
          const currentLocalVersion = localRecord.localVersion;
          const hasUncommittedPendingOps = pendingOps.some(
            (op) =>
              op.targetLocalVersion >= currentLocalVersion &&
              op.operationId !== cloudRow.last_operation_id
          );
          const hasLocalPendingChanges =
            localRecord.hasUnsyncedChanges || hasUncommittedPendingOps;

          // Never treat a previous sync's `lastOperationId` as proof that newer unsynced
          // local edits (`hasUnsyncedChanges === true` or pending outbox ops) are committed.
          // Genuine crash-recovery idempotency applies only when `cloudRow.last_operation_id`
          // matches a pending outbox op covering `localRecord.localVersion` (with no newer
          // uncommitted ops), or matches the deterministic op ID for a newer `localVersion`.
          const committedPendingOp =
            Boolean(cloudRow.last_operation_id) && !hasUncommittedPendingOps
              ? pendingOps.find(
                  (op) =>
                    op.operationId === cloudRow.last_operation_id &&
                    op.targetLocalVersion >= currentLocalVersion
                ) ?? null
              : null;

          const expectedCurrentOpId = buildDeterministicOperationId(
            localRecord.deviceId,
            currentLocalVersion
          );
          const currentUnsyncedOpAlreadyCommitted =
            hasLocalPendingChanges &&
            !hasUncommittedPendingOps &&
            Boolean(cloudRow.last_operation_id) &&
            (Boolean(committedPendingOp) ||
              (pendingOps.length === 0 &&
                localRecord.localVersion > localRecord.cloudVersion &&
                cloudRow.last_operation_id === expectedCurrentOpId));

          const alreadyCommittedLocally = hasLocalPendingChanges
            ? currentUnsyncedOpAlreadyCommitted
            : Boolean(localRecord.lastOperationId) &&
              cloudRow.last_operation_id === localRecord.lastOperationId &&
              pendingOps.length === 0;

          const localHasData =
            hasAnyUserEnteredData(localRecord.formData) || hasLocalPendingChanges;

          if (
            alreadyCommittedLocally ||
            !localHasData ||
            (!hasLocalPendingChanges && cloudRow.version >= localRecord.cloudVersion)
          ) {
            // Automatically restore the latest valid cloud application state for this user
            localRecord = {
              ...localRecord,
              id: targetAppId,
              userId: authUser.id,
              cloudVersion: cloudRow.version,
              baseVersion: cloudRow.version,
              localVersion: Math.max(localRecord.localVersion, cloudRow.version),
              lastOperationId: cloudRow.last_operation_id,
              lastEditedAt: cloudRow.updated_at,
              lastSyncedAt: new Date().toISOString(),
              hasUnsyncedChanges: false,
              formData: deepClone(cloudRow.state_payload.formData),
              workingContext: deepClone(cloudRow.state_payload.workingContext),
              baseFormData: deepClone(cloudRow.state_payload.formData),
            };
            if (!isCurrent()) {
              return {
                record: localRecord,
                localDocuments,
                unresolvedConflicts,
                didSyncWithCloud: false,
                aborted: true,
              };
            }
            await saveApplicationState(localRecord, { createInternalSnapshot: true });
            if (alreadyCommittedLocally && pendingOps.length > 0) {
              for (const op of pendingOps) {
                if (op.targetLocalVersion <= localRecord.localVersion) {
                  await removeSyncOperation(authUser.id, op.operationId);
                }
              }
            }
            didSyncWithCloud = true;
          } else if (hasLocalPendingChanges && cloudRow.version > localRecord.baseVersion) {
            // Diverged edits across devices — run safe 3-way merge
            const analysis = analyzeAndMergeFormStates(
              localRecord.baseFormData,
              localRecord.formData,
              cloudRow.state_payload.formData
            );

            if (analysis.conflicts.length > 0) {
              const conflictRecord = buildConflictRecord({
                applicationId: targetAppId,
                localVersion: localRecord.localVersion,
                cloudVersion: cloudRow.version,
                localEditedAt: localRecord.lastEditedAt,
                cloudEditedAt: cloudRow.updated_at,
                cloudDeviceId: cloudRow.device_id,
                localState: localRecord.formData,
                cloudState: cloudRow.state_payload.formData,
                cloudWorkingContext: cloudRow.state_payload.workingContext,
                autoMergedFields: analysis.autoMergedFields,
                conflicts: analysis.conflicts,
              });
              if (!isCurrent()) {
                return {
                  record: localRecord,
                  localDocuments,
                  unresolvedConflicts,
                  didSyncWithCloud: false,
                  aborted: true,
                };
              }
              await saveConflictRecord({ ...conflictRecord, userId: authUser.id });
              unresolvedConflicts = await getUnresolvedConflicts(targetAppId, authUser.id);
            } else {
              // Merged cleanly without conflicts — save & sync forward
              localRecord = {
                ...localRecord,
                id: targetAppId,
                userId: authUser.id,
                formData: analysis.mergedData,
                cloudVersion: cloudRow.version,
                baseVersion: cloudRow.version,
                localVersion: Math.max(localRecord.localVersion, cloudRow.version) + 1,
                hasUnsyncedChanges: true,
              };
              if (!isCurrent()) {
                return {
                  record: localRecord,
                  localDocuments,
                  unresolvedConflicts,
                  didSyncWithCloud: false,
                  aborted: true,
                };
              }
              await saveApplicationState(localRecord);
              await queueLocalStateForSync(localRecord);
              const syncRes = await syncApplicationWithCloud(localRecord, {
                transport,
                ignoreBackoff: true,
                isSessionStillCurrent: isCurrent,
              });
              if (!isCurrent()) {
                return {
                  record: localRecord,
                  localDocuments,
                  unresolvedConflicts,
                  didSyncWithCloud: false,
                  aborted: true,
                };
              }
              if (syncRes.status === 'device_revoked') {
                deviceRevoked = true;
              } else if (syncRes.status === 'synced' && syncRes.updatedRecord) {
                localRecord = syncRes.updatedRecord;
                didSyncWithCloud = true;
              } else if (syncRes.status === 'error' || syncRes.status === 'unauthenticated') {
                cloudRecoveryError = syncRes.errorMessage ?? 'Unable to synchronize merged changes.';
                cloudRecoveryErrorKind =
                  syncRes.errorKind ??
                  (syncRes.status === 'unauthenticated' ? 'auth' : 'unknown');
              }
            }
          } else if (hasLocalPendingChanges) {
            // Local is ahead of cloud — ensure localRecord and outbox are consistent, then push silently
            if (!localRecord.hasUnsyncedChanges) {
              localRecord = {
                ...localRecord,
                hasUnsyncedChanges: true,
              };
              await saveApplicationState(localRecord);
            }
            if (!pendingOps.some((op) => op.targetLocalVersion >= currentLocalVersion)) {
              await queueLocalStateForSync(localRecord);
            }
            const syncRes = await syncApplicationWithCloud(localRecord, {
              transport,
              ignoreBackoff: true,
              isSessionStillCurrent: isCurrent,
            });
            if (!isCurrent()) {
              return {
                record: localRecord,
                localDocuments,
                unresolvedConflicts,
                didSyncWithCloud: false,
                aborted: true,
              };
            }
            if (syncRes.status === 'device_revoked') {
              deviceRevoked = true;
            } else if (syncRes.status === 'synced' && syncRes.updatedRecord) {
              localRecord = syncRes.updatedRecord;
              didSyncWithCloud = true;
            } else if (syncRes.status === 'error' || syncRes.status === 'unauthenticated') {
              cloudRecoveryError = syncRes.errorMessage ?? 'Unable to synchronize local changes.';
              cloudRecoveryErrorKind =
                syncRes.errorKind ??
                (syncRes.status === 'unauthenticated' ? 'auth' : 'unknown');
            }
          }
        } else if (hasAnyUserEnteredData(localRecord.formData) || localRecord.hasUnsyncedChanges) {
          // No cloud record yet, push this user's own existing local draft silently
          await queueLocalStateForSync(localRecord);
          const syncRes = await syncApplicationWithCloud(localRecord, {
            transport,
            ignoreBackoff: true,
            isSessionStillCurrent: isCurrent,
          });
          if (!isCurrent()) {
            return {
              record: localRecord,
              localDocuments,
              unresolvedConflicts,
              didSyncWithCloud: false,
              aborted: true,
            };
          }
          if (syncRes.status === 'device_revoked') {
            deviceRevoked = true;
          } else if (syncRes.status === 'synced' && syncRes.updatedRecord) {
            localRecord = syncRes.updatedRecord;
            didSyncWithCloud = true;
          } else if (syncRes.status === 'error' || syncRes.status === 'unauthenticated') {
            cloudRecoveryError = syncRes.errorMessage ?? 'Unable to save draft to cloud.';
            cloudRecoveryErrorKind =
              syncRes.errorKind ??
              (syncRes.status === 'unauthenticated' ? 'auth' : 'unknown');
          }
        }
      }
    } catch (err) {
      // Cloud unreachable or denied — preserve local state and surface error for accurate status + retry
      cloudRecoveryError =
        err instanceof Error ? err.message : 'Unable to reach cloud synchronization service.';
      cloudRecoveryErrorKind = classifySupabaseError(err);
    }
  }

  localDocuments = await listLocalDocuments(targetAppId, ownerUserId);

  return {
    record: localRecord,
    localDocuments,
    unresolvedConflicts,
    didSyncWithCloud,
    deviceRevoked,
    aborted: false,
    cloudRecoveryError,
    cloudRecoveryErrorKind,
  };
}
