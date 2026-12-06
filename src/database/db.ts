import Dexie, { type Table } from 'dexie';
import type {
  ApplicationStateRecord,
  ConflictRecord,
  DeviceInfo,
  InternalSnapshotRecord,
  LocalDocumentRecord,
  PendingDocumentCleanup,
  SyncQueueItem,
} from '../types/application';

export interface UserDeviceCacheRecord extends DeviceInfo {
  userId: string;
}

export class ContinuumDatabase extends Dexie {
  applications!: Table<ApplicationStateRecord, string>;
  documents!: Table<LocalDocumentRecord, string>;
  syncQueue!: Table<SyncQueueItem, string>;
  userSyncQueue!: Table<SyncQueueItem, [string, string]>;
  snapshots!: Table<InternalSnapshotRecord, string>;
  conflicts!: Table<ConflictRecord, string>;
  devices!: Table<DeviceInfo, string>;
  userDevices!: Table<UserDeviceCacheRecord, [string, string]>;
  documentCleanupQueue!: Table<PendingDocumentCleanup, string>;

  constructor() {
    super('ContinuumPortalDB');

    this.version(1).stores({
      applications: 'id, userId, lastEditedAt, hasUnsyncedChanges',
      documents: 'id, applicationId, category, uploadStatus, addedAt',
      syncQueue: 'operationId, applicationId, userId, status, createdAt',
      snapshots: 'id, applicationId, version, createdAt',
      conflicts: 'id, applicationId, resolved, detectedAt',
      devices: 'deviceId, lastActiveAt, revoked',
    });

    this.version(2).stores({
      applications: 'id, userId, lastEditedAt, hasUnsyncedChanges',
      documents: 'id, applicationId, category, uploadStatus, addedAt',
      syncQueue: 'operationId, applicationId, userId, status, createdAt',
      snapshots: 'id, applicationId, version, createdAt',
      conflicts: 'id, applicationId, resolved, detectedAt',
      devices: 'deviceId, lastActiveAt, revoked',
      documentCleanupQueue: 'id, applicationId, userId, storagePath, createdAt',
    });

    // Version 3: enforce strict per-user isolation across local documents, snapshots,
    // conflicts, outbox queues ([userId+operationId]), and cached devices ([userId+deviceId])
    // without discarding any existing user records.
    this.version(3)
      .stores({
        applications: 'id, userId, lastEditedAt, hasUnsyncedChanges',
        documents: 'id, applicationId, userId, category, uploadStatus, addedAt',
        syncQueue: 'operationId, applicationId, userId, status, createdAt',
        userSyncQueue: '[userId+operationId], operationId, applicationId, userId, status, createdAt',
        snapshots: 'id, applicationId, userId, version, createdAt',
        conflicts: 'id, applicationId, userId, resolved, detectedAt',
        devices: 'deviceId, userId, lastActiveAt, revoked',
        userDevices: '[userId+deviceId], userId, deviceId, lastActiveAt, revoked',
        documentCleanupQueue: 'id, applicationId, userId, storagePath, createdAt',
      })
      .upgrade(async (tx) => {
        const parseUserIdFromAppId = (appId: string | undefined): string | null => {
          if (!appId || !appId.startsWith('draft:') || appId === 'draft:local') {
            return null;
          }
          const uid = appId.slice('draft:'.length).trim();
          return uid || null;
        };

        await tx
          .table('documents')
          .toCollection()
          .modify((doc: LocalDocumentRecord) => {
            if (doc.userId === undefined) {
              doc.userId = parseUserIdFromAppId(doc.applicationId);
            }
          });

        await tx
          .table('snapshots')
          .toCollection()
          .modify((snap: InternalSnapshotRecord) => {
            if (snap.userId === undefined) {
              snap.userId = parseUserIdFromAppId(snap.applicationId);
            }
          });

        await tx
          .table('conflicts')
          .toCollection()
          .modify((conflict: ConflictRecord) => {
            if (conflict.userId === undefined) {
              conflict.userId = parseUserIdFromAppId(conflict.applicationId);
            }
          });

        // Migrate any pending legacy syncQueue rows into user-scoped userSyncQueue
        const legacyOps = (await tx.table('syncQueue').toArray()) as SyncQueueItem[];
        if (legacyOps.length > 0) {
          const validOps = legacyOps.filter(
            (op) => Boolean(op.userId) && op.applicationId === `draft:${op.userId}`
          );
          if (validOps.length > 0) {
            await tx.table('userSyncQueue').bulkPut(validOps);
          }
        }
      });
  }
}

export const db = new ContinuumDatabase();
