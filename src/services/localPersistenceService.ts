import { db } from '../database/db';
import type {
  ApplicationFormData,
  ApplicationStateRecord,
  ConflictRecord,
  DeviceInfo,
  DocumentCategory,
  DocumentMetadata,
  InternalSnapshotRecord,
  LocalDocumentRecord,
  PendingDocumentCleanup,
  SyncQueueItem,
} from '../types/application';
import {
  SCHEMA_VERSION,
  createDefaultWorkingContext,
  createEmptyFormData,
  createInitialApplicationRecord,
  type SectionId,
} from '../types/application';
import { evaluateApplicationCompletion } from '../utils/completion';
import { createId, deepClone } from '../utils/format';

export const LOCAL_APPLICATION_ID = 'draft:local';

export function getApplicationStorageId(userId: string | null): string {
  return userId ? `draft:${userId}` : LOCAL_APPLICATION_ID;
}

export function getUserIdFromApplicationId(applicationId: string): string | null {
  if (!applicationId || applicationId === LOCAL_APPLICATION_ID) return null;
  if (applicationId.startsWith('draft:')) {
    const uid = applicationId.slice('draft:'.length).trim();
    return uid || null;
  }
  return null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function normalizeFormData(raw: unknown): ApplicationFormData {
  const empty = createEmptyFormData();
  if (!raw || typeof raw !== 'object') return empty;
  const obj = raw as Record<string, unknown>;
  const rawPersonal =
    obj.personal && typeof obj.personal === 'object'
      ? (obj.personal as Record<string, unknown>)
      : {};
  const rawEducation =
    obj.education && typeof obj.education === 'object'
      ? (obj.education as Record<string, unknown>)
      : {};
  const rawSp =
    obj.skillsAndProjects && typeof obj.skillsAndProjects === 'object'
      ? (obj.skillsAndProjects as Record<string, unknown>)
      : {};

  return {
    personal: {
      fullName: asString(rawPersonal.fullName),
      dateOfBirth: asString(rawPersonal.dateOfBirth),
      gender: asString(rawPersonal.gender),
      email: asString(rawPersonal.email),
      mobileNumber: asString(rawPersonal.mobileNumber),
      address: asString(rawPersonal.address),
      city: asString(rawPersonal.city),
      state: asString(rawPersonal.state),
      postalCode: asString(rawPersonal.postalCode),
    },
    education: {
      collegeName: asString(rawEducation.collegeName),
      university: asString(rawEducation.university),
      degree: asString(rawEducation.degree),
      branch: asString(rawEducation.branch),
      currentAcademicYear: asString(rawEducation.currentAcademicYear),
      currentSemester: asString(rawEducation.currentSemester),
      cgpa: asString(rawEducation.cgpa),
      graduationYear: asString(rawEducation.graduationYear),
    },
    skillsAndProjects: {
      skills: Array.isArray(rawSp.skills)
        ? rawSp.skills.filter(
            (s): s is ApplicationFormData['skillsAndProjects']['skills'][number] =>
              Boolean(s && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string')
          )
        : [],
      projects: Array.isArray(rawSp.projects)
        ? rawSp.projects
            .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
            .map((p) => ({
              id: asString(p.id) || createId('proj'),
              title: asString(p.title),
              description: asString(p.description),
              technologies: asString(p.technologies),
              link: asString(p.link),
            }))
        : [],
      achievements: asString(rawSp.achievements),
    },
    documents: Array.isArray(obj.documents)
      ? obj.documents.filter(
          (d): d is DocumentMetadata =>
            Boolean(d && typeof d === 'object' && typeof (d as { id?: unknown }).id === 'string')
        )
      : [],
  };
}

export function normalizeApplicationRecord(
  record: ApplicationStateRecord
): ApplicationStateRecord {
  const defaultCtx = createDefaultWorkingContext();
  const rawCtx =
    record.workingContext && typeof record.workingContext === 'object'
      ? record.workingContext
      : defaultCtx;
  const rawSection = Number(rawCtx.currentSection);
  const currentSection: SectionId =
    rawSection === 1 || rawSection === 2 || rawSection === 3 || rawSection === 4 || rawSection === 5
      ? rawSection
      : 1;
  const rawScrolls =
    rawCtx.sectionScrollPositions && typeof rawCtx.sectionScrollPositions === 'object'
      ? rawCtx.sectionScrollPositions
      : defaultCtx.sectionScrollPositions;

  const formData = normalizeFormData(record.formData);
  const completion = evaluateApplicationCompletion(formData);

  return {
    ...record,
    schemaVersion: SCHEMA_VERSION,
    localVersion: Number.isFinite(record.localVersion) ? record.localVersion : 0,
    cloudVersion: Number.isFinite(record.cloudVersion) ? record.cloudVersion : 0,
    baseVersion: Number.isFinite(record.baseVersion) ? record.baseVersion : 0,
    lastOperationId: typeof record.lastOperationId === 'string' ? record.lastOperationId : null,
    deviceId: asString(record.deviceId, 'unknown-device'),
    lastEditedAt: asString(record.lastEditedAt, new Date().toISOString()),
    lastSyncedAt: typeof record.lastSyncedAt === 'string' ? record.lastSyncedAt : null,
    hasUnsyncedChanges: Boolean(record.hasUnsyncedChanges),
    formData,
    workingContext: {
      currentSection,
      scrollPosition: Number.isFinite(rawCtx.scrollPosition) ? rawCtx.scrollPosition : 0,
      sectionScrollPositions: {
        1: Number.isFinite(rawScrolls[1]) ? rawScrolls[1] : 0,
        2: Number.isFinite(rawScrolls[2]) ? rawScrolls[2] : 0,
        3: Number.isFinite(rawScrolls[3]) ? rawScrolls[3] : 0,
        4: Number.isFinite(rawScrolls[4]) ? rawScrolls[4] : 0,
        5: Number.isFinite(rawScrolls[5]) ? rawScrolls[5] : 0,
      },
      lastActiveField: typeof rawCtx.lastActiveField === 'string' ? rawCtx.lastActiveField : null,
      completionPercentage: completion.overallPercentage,
      workflowStatus: rawCtx.workflowStatus === 'submitted' ? 'submitted' : 'in_progress',
      submittedAt: typeof rawCtx.submittedAt === 'string' ? rawCtx.submittedAt : null,
    },
    baseFormData: record.baseFormData ? normalizeFormData(record.baseFormData) : null,
  };
}

function assertApplicationRecordOwnership(record: ApplicationStateRecord): void {
  const expectedId = getApplicationStorageId(record.userId);
  if (record.id !== expectedId) {
    throw new Error(
      `Application storage ownership mismatch: record.id (${record.id}) does not match userId (${record.userId ?? 'null'}).`
    );
  }
}

export async function loadApplicationState(
  applicationId: string,
  expectedUserId?: string | null
): Promise<ApplicationStateRecord | null> {
  if (expectedUserId !== undefined) {
    const expectedId = getApplicationStorageId(expectedUserId);
    if (applicationId !== expectedId) {
      return null;
    }
  }

  const record = await db.applications.get(applicationId);
  if (!record || typeof record !== 'object') return null;

  if (expectedUserId !== undefined && record.userId !== expectedUserId) {
    return null;
  }

  // Defensive ownership check even when expectedUserId was omitted
  const derivedUserId = getUserIdFromApplicationId(applicationId);
  if (record.userId !== derivedUserId) {
    return null;
  }

  return normalizeApplicationRecord(record);
}

export async function saveApplicationState(
  record: ApplicationStateRecord,
  options?: { createInternalSnapshot?: boolean }
): Promise<ApplicationStateRecord> {
  assertApplicationRecordOwnership(record);

  const completion = evaluateApplicationCompletion(record.formData);
  const toSave: ApplicationStateRecord = {
    ...record,
    schemaVersion: SCHEMA_VERSION,
    workingContext: {
      ...record.workingContext,
      completionPercentage: completion.overallPercentage,
    },
  };

  await db.transaction('rw', [db.applications, db.snapshots], async () => {
    await db.applications.put(toSave);

    if (options?.createInternalSnapshot) {
      const snapshot: InternalSnapshotRecord = {
        id: createId('snap'),
        applicationId: toSave.id,
        userId: toSave.userId,
        schemaVersion: SCHEMA_VERSION,
        version: toSave.localVersion,
        deviceId: toSave.deviceId,
        createdAt: new Date().toISOString(),
        formData: deepClone(toSave.formData),
        workingContext: deepClone(toSave.workingContext),
      };
      await db.snapshots.put(snapshot);

      // Retain the 15 most recent internal snapshots per application
      const allSnapshots = await db.snapshots
        .where('applicationId')
        .equals(toSave.id)
        .sortBy('createdAt');
      if (allSnapshots.length > 15) {
        const obsolete = allSnapshots.slice(0, allSnapshots.length - 15);
        await db.snapshots.bulkDelete(obsolete.map((s) => s.id));
      }
    }
  });

  return toSave;
}

/**
 * Merges uploaded document status from a completed sync into a newer local document list
 * without dropping newly added documents or restoring deleted documents.
 */
export function mergeUploadedDocumentsMetadata(
  newerDocuments: DocumentMetadata[],
  syncedDocuments: DocumentMetadata[]
): DocumentMetadata[] {
  const syncedById = new Map<string, DocumentMetadata>();
  for (const doc of syncedDocuments) {
    syncedById.set(doc.id, doc);
  }
  return newerDocuments.map((doc) => {
    const synced = syncedById.get(doc.id);
    if (
      synced &&
      synced.uploadStatus === 'uploaded' &&
      synced.storagePath &&
      doc.uploadStatus !== 'uploaded'
    ) {
      return {
        ...doc,
        uploadStatus: synced.uploadStatus,
        storagePath: synced.storagePath,
        uploadedAt: synced.uploadedAt,
        lastError: null,
      };
    }
    return doc;
  });
}

/**
 * Atomically commits a confirmed cloud sync result to IndexedDB.
 * If newer local edits arrived while the network sync was in flight (stored.localVersion > syncedLocalVersion),
 * preserves the newer local formData/workingContext/hasUnsyncedChanges=true and updates only cloud sync metadata.
 */
export async function commitCloudSyncSafely(params: {
  syncedLocalVersion: number;
  syncedCandidate: ApplicationStateRecord;
  syncedFormData: ApplicationFormData;
  nextCloudVersion: number;
  lastSyncedAt: string;
  inMemoryLatest?: ApplicationStateRecord | null;
  createInternalSnapshot?: boolean;
}): Promise<{
  record: ApplicationStateRecord;
  hadNewerLocalEdits: boolean;
}> {
  assertApplicationRecordOwnership(params.syncedCandidate);

  let finalRecord: ApplicationStateRecord = params.syncedCandidate;
  let hadNewerLocalEdits = false;

  await db.transaction('rw', [db.applications, db.snapshots], async () => {
    const stored = await db.applications.get(params.syncedCandidate.id);

    // Choose the newest local candidate between IndexedDB and in-memory Zustand state
    // strictly matching BOTH application id and owner userId
    let newestLocal: ApplicationStateRecord | null =
      stored && stored.userId === params.syncedCandidate.userId ? stored : null;
    if (
      params.inMemoryLatest &&
      params.inMemoryLatest.id === params.syncedCandidate.id &&
      params.inMemoryLatest.userId === params.syncedCandidate.userId &&
      (!newestLocal || params.inMemoryLatest.localVersion > newestLocal.localVersion)
    ) {
      newestLocal = params.inMemoryLatest;
    }

    if (newestLocal && newestLocal.localVersion > params.syncedLocalVersion) {
      hadNewerLocalEdits = true;
      const mergedDocuments = mergeUploadedDocumentsMetadata(
        newestLocal.formData.documents,
        params.syncedFormData.documents
      );
      const preservedFormData: ApplicationFormData = {
        ...newestLocal.formData,
        documents: mergedDocuments,
      };
      const completion = evaluateApplicationCompletion(preservedFormData);

      finalRecord = {
        ...newestLocal,
        schemaVersion: SCHEMA_VERSION,
        cloudVersion: params.nextCloudVersion,
        baseVersion: params.nextCloudVersion,
        localVersion: Math.max(newestLocal.localVersion, params.nextCloudVersion + 1),
        lastSyncedAt: params.lastSyncedAt,
        hasUnsyncedChanges: true,
        formData: preservedFormData,
        workingContext: {
          ...newestLocal.workingContext,
          completionPercentage: completion.overallPercentage,
        },
        baseFormData: deepClone(params.syncedFormData),
      };

      await db.applications.put(finalRecord);
      return;
    }

    const completion = evaluateApplicationCompletion(params.syncedCandidate.formData);
    finalRecord = {
      ...params.syncedCandidate,
      schemaVersion: SCHEMA_VERSION,
      workingContext: {
        ...params.syncedCandidate.workingContext,
        completionPercentage: completion.overallPercentage,
      },
    };
    await db.applications.put(finalRecord);

    if (params.createInternalSnapshot) {
      const snapshot: InternalSnapshotRecord = {
        id: createId('snap'),
        applicationId: finalRecord.id,
        userId: finalRecord.userId,
        schemaVersion: SCHEMA_VERSION,
        version: finalRecord.localVersion,
        deviceId: finalRecord.deviceId,
        createdAt: new Date().toISOString(),
        formData: deepClone(finalRecord.formData),
        workingContext: deepClone(finalRecord.workingContext),
      };
      await db.snapshots.put(snapshot);

      const allSnapshots = await db.snapshots
        .where('applicationId')
        .equals(finalRecord.id)
        .sortBy('createdAt');
      if (allSnapshots.length > 15) {
        const obsolete = allSnapshots.slice(0, allSnapshots.length - 15);
        await db.snapshots.bulkDelete(obsolete.map((s) => s.id));
      }
    }
  });

  return { record: finalRecord, hadNewerLocalEdits };
}

export async function saveLocalDocument(
  applicationId: string,
  category: DocumentCategory,
  file: File
): Promise<LocalDocumentRecord> {
  const userId = getUserIdFromApplicationId(applicationId);
  const record: LocalDocumentRecord = {
    id: createId('doc'),
    applicationId,
    userId,
    category,
    name: file.name,
    size: file.size,
    mimeType: file.type || 'application/octet-stream',
    addedAt: new Date().toISOString(),
    uploadStatus: 'stored_locally',
    storagePath: null,
    uploadedAt: null,
    lastError: null,
    fileBlob: file,
  };

  await db.documents.put(record);
  return record;
}

export async function cacheDownloadedLocalDocument(
  applicationId: string,
  metadata: DocumentMetadata,
  fileBlob: Blob
): Promise<LocalDocumentRecord> {
  const userId = getUserIdFromApplicationId(applicationId);
  const record: LocalDocumentRecord = {
    ...metadata,
    applicationId,
    userId,
    fileBlob,
  };
  await db.documents.put(record);
  return record;
}

export async function listLocalDocuments(
  applicationId: string,
  expectedUserId?: string | null
): Promise<LocalDocumentRecord[]> {
  const docs = await db.documents.where('applicationId').equals(applicationId).toArray();
  const targetUserId =
    expectedUserId !== undefined ? expectedUserId : getUserIdFromApplicationId(applicationId);
  return docs.filter((doc) => {
    if (doc.applicationId !== applicationId) return false;
    if (doc.userId !== undefined && doc.userId !== targetUserId) return false;
    return true;
  });
}

export async function getLocalDocument(
  documentId: string,
  expectedApplicationId?: string
): Promise<LocalDocumentRecord | undefined> {
  const doc = await db.documents.get(documentId);
  if (!doc) return undefined;
  if (expectedApplicationId && doc.applicationId !== expectedApplicationId) {
    return undefined;
  }
  return doc;
}

export async function updateLocalDocumentMetadata(
  documentId: string,
  patch: Partial<DocumentMetadata>,
  expectedApplicationId?: string
): Promise<void> {
  if (expectedApplicationId) {
    const existing = await db.documents.get(documentId);
    if (!existing || existing.applicationId !== expectedApplicationId) {
      return;
    }
  }
  await db.documents.update(documentId, patch);
}

export async function deleteLocalDocument(
  documentId: string,
  expectedApplicationId?: string
): Promise<void> {
  if (expectedApplicationId) {
    const existing = await db.documents.get(documentId);
    if (!existing || existing.applicationId !== expectedApplicationId) {
      return;
    }
  }
  await db.documents.delete(documentId);
}

export async function enqueueDocumentCleanup(params: {
  applicationId: string;
  userId: string;
  storagePath: string;
}): Promise<PendingDocumentCleanup> {
  if (params.applicationId !== getApplicationStorageId(params.userId)) {
    throw new Error('Document cleanup ownership mismatch.');
  }
  return db.transaction('rw', db.documentCleanupQueue, async () => {
    const existing = await db.documentCleanupQueue
      .where('storagePath')
      .equals(params.storagePath)
      .filter((item) => item.userId === params.userId)
      .first();

    if (existing) {
      return existing;
    }

    const record: PendingDocumentCleanup = {
      id: createId('cleanup'),
      applicationId: params.applicationId,
      userId: params.userId,
      storagePath: params.storagePath,
      createdAt: new Date().toISOString(),
      attempts: 0,
      lastError: null,
    };

    await db.documentCleanupQueue.put(record);
    return record;
  });
}

export async function getPendingDocumentCleanups(
  userId: string
): Promise<PendingDocumentCleanup[]> {
  return db.documentCleanupQueue
    .where('userId')
    .equals(userId)
    .sortBy('createdAt');
}

export async function updateDocumentCleanup(
  id: string,
  patch: Partial<PendingDocumentCleanup>
): Promise<void> {
  await db.documentCleanupQueue.update(id, patch);
}

export async function removeDocumentCleanup(id: string): Promise<void> {
  await db.documentCleanupQueue.delete(id);
}

const STALE_PROCESSING_MS = 30_000;

/**
 * Enqueues a sync operation strictly scoped by [userId+operationId] so multiple accounts
 * using the same browser/deviceId NEVER overwrite or cross-contaminate each other's outbox.
 */
export async function enqueueSyncOperation(item: SyncQueueItem): Promise<SyncQueueItem> {
  if (!item.userId || item.applicationId !== getApplicationStorageId(item.userId)) {
    throw new Error('Sync operation ownership mismatch.');
  }

  return db.transaction('rw', db.userSyncQueue, async () => {
    const existing = await db.userSyncQueue
      .where('applicationId')
      .equals(item.applicationId)
      .filter((op) => op.userId === item.userId)
      .toArray();

    // If an operation already exists for the exact same targetLocalVersion, preserve its operationId
    // so retries remain strictly idempotent against the cloud server.
    const sameVersion = existing.find(
      (op) => op.targetLocalVersion === item.targetLocalVersion
    );
    if (sameVersion) {
      const refreshed: SyncQueueItem = {
        ...sameVersion,
        baseVersion: item.baseVersion,
        status: sameVersion.status === 'processing' ? 'processing' : 'pending',
        nextRetryAt: null,
      };
      await db.userSyncQueue.put(refreshed);
      return refreshed;
    }

    const now = Date.now();
    const removable = existing.filter((op) => {
      if (op.status === 'pending' || op.status === 'failed') return true;
      const ageMs = now - new Date(op.createdAt).getTime();
      return op.status === 'processing' && ageMs > STALE_PROCESSING_MS;
    });

    if (removable.length > 0) {
      await db.userSyncQueue.bulkDelete(
        removable.map((op) => [op.userId, op.operationId] as [string, string])
      );
    }

    await db.userSyncQueue.put(item);
    return item;
  });
}

export async function recoverStaleSyncOperations(
  applicationId: string,
  expectedUserId?: string
): Promise<void> {
  const targetUserId = expectedUserId ?? getUserIdFromApplicationId(applicationId);
  if (!targetUserId) return;

  const ops = await db.userSyncQueue
    .where('applicationId')
    .equals(applicationId)
    .filter((op) => op.userId === targetUserId && op.status === 'processing')
    .toArray();

  const now = Date.now();
  for (const op of ops) {
    const ageMs = now - new Date(op.createdAt).getTime();
    if (ageMs > STALE_PROCESSING_MS) {
      await db.userSyncQueue.update([op.userId, op.operationId], {
        status: 'pending',
        nextRetryAt: null,
      });
    }
  }
}

export async function getPendingSyncOperations(
  applicationId: string,
  expectedUserId?: string
): Promise<SyncQueueItem[]> {
  const targetUserId = expectedUserId ?? getUserIdFromApplicationId(applicationId);
  if (!targetUserId) return [];

  const ops = await db.userSyncQueue
    .where('applicationId')
    .equals(applicationId)
    .filter((op) => op.userId === targetUserId)
    .toArray();

  return ops.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function updateSyncOperation(
  userId: string,
  operationId: string,
  patch: Partial<SyncQueueItem>
): Promise<void> {
  await db.userSyncQueue.update([userId, operationId], patch);
}

export async function removeSyncOperation(
  userId: string,
  operationId: string
): Promise<void> {
  await db.userSyncQueue.delete([userId, operationId]);
}

export async function saveConflictRecord(conflict: ConflictRecord): Promise<void> {
  const userId = conflict.userId ?? getUserIdFromApplicationId(conflict.applicationId);
  const existing = await db.conflicts
    .where('applicationId')
    .equals(conflict.applicationId)
    .filter(
      (c) =>
        !c.resolved &&
        c.localVersion === conflict.localVersion &&
        c.cloudVersion === conflict.cloudVersion
    )
    .first();

  if (existing) {
    return;
  }

  await db.conflicts.put({
    ...conflict,
    userId,
  });
}

export async function getUnresolvedConflicts(
  applicationId: string,
  expectedUserId?: string | null
): Promise<ConflictRecord[]> {
  const targetUserId =
    expectedUserId !== undefined ? expectedUserId : getUserIdFromApplicationId(applicationId);
  return db.conflicts
    .where('applicationId')
    .equals(applicationId)
    .filter((c) => !c.resolved && (c.userId === undefined || c.userId === targetUserId))
    .toArray();
}

export async function markConflictResolved(
  conflictId: string,
  expectedApplicationId?: string
): Promise<void> {
  if (expectedApplicationId) {
    const existing = await db.conflicts.get(conflictId);
    if (!existing || existing.applicationId !== expectedApplicationId) {
      return;
    }
  }
  await db.conflicts.update(conflictId, { resolved: true });
}

export async function saveLocalDevice(
  device: DeviceInfo,
  userId: string | null = null
): Promise<void> {
  if (userId) {
    await db.userDevices.put({
      ...device,
      userId,
    });
  } else {
    await db.devices.put({
      ...device,
      userId: null,
    });
  }
}

export async function replaceStoredDevicesForUser(
  userId: string,
  devices: DeviceInfo[]
): Promise<void> {
  await db.transaction('rw', db.userDevices, async () => {
    await db.userDevices.where('userId').equals(userId).delete();
    if (devices.length > 0) {
      await db.userDevices.bulkPut(devices.map((d) => ({ ...d, userId })));
    }
  });
}

export async function getStoredDevices(userId?: string | null): Promise<DeviceInfo[]> {
  if (userId) {
    const rows = await db.userDevices.where('userId').equals(userId).toArray();
    return rows.sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
  }
  const localRows = await db.devices
    .filter((d) => !d.userId)
    .toArray();
  return localRows.sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
}

/**
 * Clears ONLY the specified user's (or local-only) browser application data without touching
 * any other account's locally persisted drafts, documents, or sync queues on the same browser.
 */
export async function clearAllLocalApplicationData(
  currentUserId: string | null,
  deviceId: string
): Promise<ApplicationStateRecord> {
  const targetAppId = getApplicationStorageId(currentUserId);

  await db.transaction(
    'rw',
    [
      db.applications,
      db.documents,
      db.syncQueue,
      db.userSyncQueue,
      db.snapshots,
      db.conflicts,
      db.documentCleanupQueue,
      db.userDevices,
    ],
    async () => {
      await db.applications.delete(targetAppId);
      await db.documents.where('applicationId').equals(targetAppId).delete();
      await db.snapshots.where('applicationId').equals(targetAppId).delete();
      await db.conflicts.where('applicationId').equals(targetAppId).delete();
      await db.syncQueue.where('applicationId').equals(targetAppId).delete();

      if (currentUserId) {
        await db.userSyncQueue.where('userId').equals(currentUserId).delete();
        await db.documentCleanupQueue.where('userId').equals(currentUserId).delete();
        await db.userDevices.where('userId').equals(currentUserId).delete();
      } else {
        await db.documentCleanupQueue.where('applicationId').equals(targetAppId).delete();
      }
    }
  );

  const fresh = createInitialApplicationRecord(targetAppId, currentUserId, deviceId);
  await db.applications.put(fresh);
  return fresh;
}
