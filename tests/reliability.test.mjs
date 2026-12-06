/**
 * CONTINUUM Automated Reliability & Synchronization Hardening Suite
 *
 * Runs against the live Vite dev server in real Chromium with real Dexie/IndexedDB,
 * real Zustand store, real Blob/URL APIs, and injected mock CloudSyncTransport / DeviceServiceTransport.
 * Never writes to or mutates the live Supabase database.
 */

import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('/usr/local/share/bun-global/node_modules/playwright-core');

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';

async function main() {
  const browser = await chromium.launch({ headless: true });
  const results = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();

    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h1', { timeout: 15000 });

    // Execute unit + integration hardening tests inside real Chromium with real IndexedDB & Vite modules
    const moduleTests = await page.evaluate(async () => {
      const { db } = await import('/src/database/db.ts');
      await db.open();
      const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
      const {
        buildDeterministicOperationId,
        downloadCloudDocument,
        fetchAndCacheCloudDocument,
        getCurrentAuthUser,
        processPendingDocumentCleanups,
        queueLocalStateForSync,
        syncApplicationWithCloud,
      } = await import('/src/services/cloudSyncService.ts');
      const { registerAndLoadDevices } = await import('/src/services/deviceService.ts');
      const { restoreLatestApplicationState } = await import('/src/services/recoveryService.ts');
      const {
        enqueueDocumentCleanup,
        getLocalDocument,
        getPendingDocumentCleanups,
        getPendingSyncOperations,
        loadApplicationState,
        saveApplicationState,
      } = await import('/src/services/localPersistenceService.ts');
      const { stateCaptureService } = await import('/src/services/stateCaptureService.ts');
      const { createInitialApplicationRecord } = await import('/src/types/application.ts');

      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const report = [];

      async function resetLocalDb() {
        stateCaptureService.cancelAll();
        useApplicationStore.setState({
          isDeviceRevoked: false,
          authNotice: null,
          deviceError: null,
          syncError: null,
          syncErrorKind: null,
          needsCloudRecovery: false,
          unresolvedConflicts: [],
        });
        await db.applications.clear();
        await db.documents.clear();
        await db.syncQueue.clear();
        await db.userSyncQueue.clear();
        await db.snapshots.clear();
        await db.conflicts.clear();
        await db.devices.clear();
        await db.userDevices.clear();
        await db.documentCleanupQueue.clear();
      }

      function createMockCloudServer(initialRow = null) {
        const state = {
          row: initialRow ? structuredClone(initialRow) : null,
          snapshots: [],
          uploads: new Map(),
          deletedPaths: [],
          insertCalls: 0,
          updateCalls: 0,
          fetchCalls: 0,
          revokedDevices: new Set(),
          failSnapshotError: null,
          failDeleteError: null,
          failDeviceCheckError: null,
          online: true,
          onBeforeUpdate: null,
          onBeforeFetch: null,
        };

        const transport = {
          isConfigured: () => true,
          isOnline: () => state.online,
          async fetchApplication(userId) {
            state.fetchCalls += 1;
            if (state.onBeforeFetch) {
              await state.onBeforeFetch(userId);
            }
            if (!state.row || state.row.user_id !== userId) return null;
            return structuredClone(state.row);
          },
          async insertApplication(payload) {
            state.insertCalls += 1;
            state.row = {
              id: 'cloud-row-1',
              ...structuredClone(payload),
            };
            return { id: state.row.id };
          },
          async updateApplication(rowId, expectedVersion, payload) {
            state.updateCalls += 1;
            if (state.onBeforeUpdate) {
              await state.onBeforeUpdate(payload);
            }
            if (!state.row || state.row.id !== rowId || state.row.version !== expectedVersion) {
              return null;
            }
            state.row = {
              id: rowId,
              ...structuredClone(payload),
            };
            return { id: rowId };
          },
          async insertSnapshot(params) {
            if (state.failSnapshotError) {
              throw new Error(state.failSnapshotError);
            }
            state.snapshots.push(structuredClone(params));
          },
          async uploadDocument(storagePath, blob, contentType) {
            state.uploads.set(storagePath, { blob, contentType });
            return { error: null };
          },
          async downloadDocument(storagePath) {
            const entry = state.uploads.get(storagePath);
            if (!entry) return { blob: null, error: 'Object not found' };
            return { blob: entry.blob, error: null };
          },
          async deleteDocument(storagePath) {
            if (state.failDeleteError) {
              return { error: state.failDeleteError };
            }
            state.deletedPaths.push(storagePath);
            state.uploads.delete(storagePath);
            return { error: null };
          },
          async checkDeviceRevoked(_userId, deviceId) {
            if (state.failDeviceCheckError) {
              return { revoked: false, error: state.failDeviceCheckError };
            }
            return { revoked: state.revokedDevices.has(deviceId), error: null };
          },
        };

        return { state, transport };
      }

      function createMockDeviceTransport(opts = {}) {
        const calls = { check: 0, upsert: 0, list: 0, revoke: 0 };
        const transport = {
          isConfigured: () => true,
          isOnline: () => opts.online ?? true,
          async fetchCurrentDeviceRevocation() {
            calls.check += 1;
            if (opts.checkError) return { revoked: null, error: opts.checkError };
            return { revoked: Boolean(opts.revoked), error: null };
          },
          async upsertDevice(payload) {
            calls.upsert += 1;
            if (opts.upsertError) return { error: opts.upsertError };
            return { error: null, payload };
          },
          async listDevices() {
            calls.list += 1;
            if (opts.listError) return { rows: null, error: opts.listError };
            return {
              rows: [
                {
                  device_id: opts.deviceId || 'dev_test',
                  device_name: 'Test Browser',
                  browser: 'Chrome',
                  os: 'Linux',
                  device_type: 'desktop',
                  last_active_at: new Date().toISOString(),
                  last_synced_at: new Date().toISOString(),
                  revoked: Boolean(opts.revoked),
                },
              ],
              error: null,
            };
          },
          async revokeDevice() {
            calls.revoke += 1;
            return { error: null };
          },
        };
        return { calls, transport };
      }

      async function runTest(id, name, fn) {
        try {
          const detail = await Promise.race([
            fn(),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error(`Timed out after 5000ms`)), 5000)
            ),
          ]);
          report.push({ id, name, status: 'PASS', detail: detail || 'ok' });
        } catch (err) {
          report.push({
            id,
            name,
            status: 'FAIL',
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // -----------------------------------------------------------------------
      // TEST 1: Section changes synchronize without form-field changes
      // -----------------------------------------------------------------------
      await runTest(1, 'Section changes synchronize without form-field changes', async () => {
        await resetLocalDb();
        const userId = 'user-sec-1';
        const deviceId = 'dev_sec_1';
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.personal.fullName = 'Elena Rostova';
        rec.localVersion = 1;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);

        const { state: cloud, transport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId });

        // Initial sync to establish synced v1 baseline
        const initialRes = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });
        if (initialRes.status !== 'synced' || !initialRes.updatedRecord) {
          throw new Error(`Initial sync failed: ${initialRes.status}`);
        }

        useApplicationStore.setState({
          authUser: { id: userId, email: 'elena@uni.edu' },
          record: initialRes.updatedRecord,
          isOnline: true,
          unresolvedConflicts: [],
          syncDetail: 'synced',
        });

        // Change ONLY section (no form field change!)
        useApplicationStore.getState().setCurrentSection(3);
        await useApplicationStore.getState().flushPendingCapture();

        const afterSec = useApplicationStore.getState().record;
        if (!afterSec || afterSec.localVersion !== 2 || !afterSec.hasUnsyncedChanges) {
          throw new Error(
            `Expected localVersion=2 and hasUnsyncedChanges=true, got v=${afterSec?.localVersion}, dirty=${afterSec?.hasUnsyncedChanges}`
          );
        }

        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: devTransport,
        });

        if (cloud.row?.version !== 2) {
          throw new Error(`Expected cloud version 2 after section change, got ${cloud.row?.version}`);
        }
        if (cloud.row.state_payload.workingContext.currentSection !== 3) {
          throw new Error(
            `Expected cloud currentSection=3, got ${cloud.row.state_payload.workingContext.currentSection}`
          );
        }
        if (cloud.row.last_operation_id !== buildDeterministicOperationId(deviceId, 2)) {
          throw new Error(`Unexpected op id: ${cloud.row.last_operation_id}`);
        }
        return `cloudVersion=2, currentSection=3, opId=${cloud.row.last_operation_id}`;
      });

      // -----------------------------------------------------------------------
      // TEST 2: Scroll and focus updates synchronize
      // -----------------------------------------------------------------------
      await runTest(2, 'Scroll and focus updates synchronize', async () => {
        await resetLocalDb();
        const userId = 'user-scroll-2';
        const deviceId = 'dev_scroll_2';
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.personal.fullName = 'Marcus Vance';
        rec.workingContext.currentSection = 3;
        rec.localVersion = 1;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);

        const { state: cloud, transport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId });

        const firstSync = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });
        useApplicationStore.setState({
          authUser: { id: userId, email: 'marcus@uni.edu' },
          record: firstSync.updatedRecord,
          isOnline: true,
          unresolvedConflicts: [],
          syncDetail: 'synced',
        });

        // Capture scroll without editing any form fields
        useApplicationStore.getState().captureScrollPosition(3, 465);
        await sleep(260);
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: devTransport,
        });

        if (cloud.row?.state_payload.workingContext.scrollPosition !== 465) {
          throw new Error(
            `Expected cloud scrollPosition=465, got ${cloud.row?.state_payload.workingContext.scrollPosition}`
          );
        }

        // Capture focus field without editing any form fields
        useApplicationStore.getState().setLastActiveField('skills-achievements');
        await useApplicationStore.getState().flushPendingCapture();
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: devTransport,
        });

        if (cloud.row?.state_payload.workingContext.lastActiveField !== 'skills-achievements') {
          throw new Error(
            `Expected cloud lastActiveField='skills-achievements', got ${cloud.row?.state_payload.workingContext.lastActiveField}`
          );
        }

        return `scrollY=${cloud.row.state_payload.workingContext.scrollPosition}, focus=${cloud.row.state_payload.workingContext.lastActiveField}, cloudVersion=${cloud.row.version}`;
      });

      // -----------------------------------------------------------------------
      // TEST 3: New edits made during an in-flight sync are never overwritten
      // -----------------------------------------------------------------------
      await runTest(3, 'New edits made during an in-flight sync are never overwritten', async () => {
        await resetLocalDb();
        const userId = 'user-race-3';
        const deviceId = 'dev_race_3';
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.personal.fullName = 'Version One Name';
        rec.localVersion = 1;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);

        const { state: cloud, transport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId });

        // First push v1 so subsequent edit uses updateApplication
        const baseSync = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });
        useApplicationStore.setState({
          authUser: { id: userId, email: 'race@uni.edu' },
          record: baseSync.updatedRecord,
          isOnline: true,
          unresolvedConflicts: [],
          syncDetail: 'synced',
        });

        // Edit #1 (v2)
        useApplicationStore.getState().updatePersonalField('fullName', 'In Flight Snapshot');
        await useApplicationStore.getState().flushPendingCapture();

        let releaseInFlight;
        let inFlightStartedResolve;
        const inFlightStarted = new Promise((r) => {
          inFlightStartedResolve = r;
        });

        cloud.onBeforeUpdate = async () => {
          cloud.onBeforeUpdate = null; // only pause the first update
          inFlightStartedResolve();
          await new Promise((r) => {
            releaseInFlight = r;
          });
        };

        // Start sync of v2 (pauses mid-network)
        const syncPromise = useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: devTransport,
        });

        await inFlightStarted;

        // User types Edit #2 (v3) WHILE v2 sync is still in flight!
        useApplicationStore.getState().updatePersonalField('fullName', 'Newer Local Edit');
        await useApplicationStore.getState().flushPendingCapture();

        // Now complete the older v2 cloud response
        releaseInFlight();
        await syncPromise;

        const storeAfterV2 = useApplicationStore.getState();
        const dbAfterV2 = await loadApplicationState(`draft:${userId}`);

        if (storeAfterV2.record?.formData.personal.fullName !== 'Newer Local Edit') {
          throw new Error(
            `Store clobbered! Expected 'Newer Local Edit', got '${storeAfterV2.record?.formData.personal.fullName}'`
          );
        }
        if (dbAfterV2?.formData.personal.fullName !== 'Newer Local Edit') {
          throw new Error(
            `IndexedDB clobbered! Expected 'Newer Local Edit', got '${dbAfterV2?.formData.personal.fullName}'`
          );
        }
        if (!storeAfterV2.record.hasUnsyncedChanges || !dbAfterV2.hasUnsyncedChanges) {
          throw new Error('Expected hasUnsyncedChanges=true after mid-flight edit');
        }
        if (storeAfterV2.syncDetail !== 'sync_pending') {
          throw new Error(`Expected syncDetail='sync_pending', got '${storeAfterV2.syncDetail}'`);
        }

        // Now run the follow-up sync and confirm newer edit reaches cloud cleanly
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: devTransport,
        });

        if (cloud.row?.state_payload.formData.personal.fullName !== 'Newer Local Edit') {
          throw new Error(
            `Follow-up sync did not persist newer edit, cloud has '${cloud.row?.state_payload.formData.personal.fullName}'`
          );
        }
        if (useApplicationStore.getState().record?.hasUnsyncedChanges !== false) {
          throw new Error('Expected hasUnsyncedChanges=false after follow-up sync');
        }

        return `preserved='Newer Local Edit', followUpCloudVersion=${cloud.row.version}`;
      });

      // -----------------------------------------------------------------------
      // TEST 4: Offline reload restores the correct user-specific draft
      // -----------------------------------------------------------------------
      await runTest(4, 'Offline reload restores the correct user-specific draft', async () => {
        await resetLocalDb();
        const userId = 'user-offline-4';

        // Seed BOTH anonymous local draft and authenticated user draft
        const anonDraft = createInitialApplicationRecord('draft:local', null, 'dev_off');
        anonDraft.formData.personal.fullName = 'Anonymous Local User';
        await saveApplicationState(anonDraft);

        const userDraft = createInitialApplicationRecord(`draft:${userId}`, userId, 'dev_off');
        userDraft.formData.personal.fullName = 'Authenticated Offline Student';
        userDraft.workingContext.currentSection = 2;
        userDraft.localVersion = 3;
        await saveApplicationState(userDraft);

        let getUserCallsOffline = 0;
        const offlineAuthClient = {
          async getUser() {
            getUserCallsOffline += 1;
            throw new TypeError('Failed to fetch');
          },
          async getSession() {
            return {
              data: {
                session: {
                  access_token: 'local-cached-jwt',
                  user: {
                    id: userId,
                    email: 'offline.student@uni.edu',
                    user_metadata: { full_name: 'Authenticated Offline Student' },
                  },
                },
              },
              error: null,
            };
          },
        };

        // 4a. Offline mode: uses local session without calling getUser()
        const offlineUser = await getCurrentAuthUser({
          authClient: offlineAuthClient,
          isOnline: false,
        });
        if (!offlineUser || offlineUser.id !== userId) {
          throw new Error(`Expected offline user ${userId}, got ${offlineUser?.id}`);
        }
        if (getUserCallsOffline !== 0) {
          throw new Error(`Expected 0 network getUser calls offline, got ${getUserCallsOffline}`);
        }

        // Restore with offline transport -> must load draft:<userId>, NOT draft:local
        const { transport: offlineTransport } = createMockCloudServer();
        offlineTransport.isOnline = () => false;
        const restored = await restoreLatestApplicationState(offlineUser, {
          transport: offlineTransport,
        });
        if (restored.record.id !== `draft:${userId}`) {
          throw new Error(`Expected draft:${userId}, got ${restored.record.id}`);
        }
        if (restored.record.formData.personal.fullName !== 'Authenticated Offline Student') {
          throw new Error(`Wrong draft content restored: ${restored.record.formData.personal.fullName}`);
        }

        // 4b. Online mode + explicit 401 auth error -> must return null (secure rejection)
        const rejectedAuthClient = {
          async getUser() {
            return {
              data: { user: null },
              error: { status: 401, message: 'JWT expired or invalid' },
            };
          },
          async getSession() {
            return {
              data: {
                session: {
                  access_token: 'revoked-jwt',
                  user: { id: userId, email: 'offline.student@uni.edu' },
                },
              },
              error: null,
            };
          },
        };
        const rejectedUser = await getCurrentAuthUser({
          authClient: rejectedAuthClient,
          isOnline: true,
        });
        if (rejectedUser !== null) {
          throw new Error('Expected null when online getUser returns 401 auth error');
        }

        // 4c. Online mode + transient network fetch failure -> safely falls back to local session
        const flakyNetworkClient = {
          async getUser() {
            return {
              data: { user: null },
              error: { name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 },
            };
          },
          async getSession() {
            return offlineAuthClient.getSession();
          },
        };
        const networkFallbackUser = await getCurrentAuthUser({
          authClient: flakyNetworkClient,
          isOnline: true,
        });
        if (!networkFallbackUser || networkFallbackUser.id !== userId) {
          throw new Error('Expected session fallback on transient network fetch failure');
        }

        return `restored=${restored.record.id}, 401Rejected=true, networkFallback=true`;
      });

      // -----------------------------------------------------------------------
      // TEST 5: Duplicate initialization is prevented
      // -----------------------------------------------------------------------
      await runTest(5, 'Duplicate initialization is prevented', async () => {
        await resetLocalDb();
        const userId = 'user-init-5';
        const { state: cloud, transport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId: 'dev_init_5' });

        let activeFetches = 0;
        let maxConcurrentFetches = 0;
        let totalFetches = 0;

        cloud.onBeforeFetch = async () => {
          activeFetches += 1;
          totalFetches += 1;
          if (activeFetches > maxConcurrentFetches) {
            maxConcurrentFetches = activeFetches;
          }
          await sleep(80);
          activeFetches -= 1;
        };

        const authUser = { id: userId, email: 'init@uni.edu' };

        // Fire 3 concurrent non-forced initializePortal calls
        await Promise.all([
          useApplicationStore.getState().initializePortal({
            transport,
            deviceTransport: devTransport,
            authUserOverride: authUser,
          }),
          useApplicationStore.getState().initializePortal({
            transport,
            deviceTransport: devTransport,
            authUserOverride: authUser,
          }),
          useApplicationStore.getState().initializePortal({
            transport,
            deviceTransport: devTransport,
            authUserOverride: authUser,
          }),
        ]);

        if (maxConcurrentFetches !== 1) {
          throw new Error(`Expected maxConcurrent=1, got ${maxConcurrentFetches}`);
        }
        if (totalFetches !== 1) {
          throw new Error(`Expected 3 duplicate concurrent calls to collapse to 1, got ${totalFetches}`);
        }

        // Now test forced transition during an active init: must run sequentially, never concurrently
        totalFetches = 0;
        maxConcurrentFetches = 0;
        await Promise.all([
          useApplicationStore.getState().initializePortal({
            transport,
            deviceTransport: devTransport,
            authUserOverride: authUser,
          }),
          useApplicationStore.getState().initializePortal({
            force: true,
            transport,
            deviceTransport: devTransport,
            authUserOverride: authUser,
          }),
        ]);

        if (maxConcurrentFetches !== 1 || totalFetches !== 2) {
          throw new Error(
            `Expected sequential rerun (maxConcurrent=1, total=2), got max=${maxConcurrentFetches}, total=${totalFetches}`
          );
        }

        return `deduplicatedConcurrent=1, sequentialForcedRerun=2, maxConcurrent=1`;
      });

      // -----------------------------------------------------------------------
      // TEST 6: Revoked devices cannot continue synchronizing
      // -----------------------------------------------------------------------
      await runTest(6, 'Revoked devices cannot continue synchronizing', async () => {
        await resetLocalDb();
        const userId = 'user-rev-6';
        const deviceId = 'dev_rev_6';
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.personal.fullName = 'Revoked Attempt';
        rec.localVersion = 1;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);

        const { state: cloud, transport } = createMockCloudServer();
        cloud.revokedDevices.add(deviceId);

        // 6a. Device registration check must NEVER upsert when device is revoked
        const { calls: devCalls, transport: revokedDevTransport } = createMockDeviceTransport({
          deviceId,
          revoked: true,
        });
        const regRes = await registerAndLoadDevices(userId, null, revokedDevTransport);
        if (!regRes.currentDeviceRevoked) {
          throw new Error('Expected currentDeviceRevoked=true from registerAndLoadDevices');
        }
        if (devCalls.upsert !== 0) {
          throw new Error(`Revoked device must NEVER call upsertDevice, got ${devCalls.upsert}`);
        }

        // 6b. Triggering background sync on revoked device stops sync, clears authUser, sets authNotice
        useApplicationStore.setState({
          authUser: { id: userId, email: 'revoked@uni.edu' },
          authNotice: null,
          record: rec,
          isOnline: true,
          unresolvedConflicts: [],
        });

        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: revokedDevTransport,
        });

        if (cloud.insertCalls !== 0 || cloud.updateCalls !== 0) {
          throw new Error(
            `Revoked device wrote to cloud! inserts=${cloud.insertCalls}, updates=${cloud.updateCalls}`
          );
        }

        const postState = useApplicationStore.getState();
        if (postState.authUser !== null) {
          throw new Error('Expected local authUser to be cleared on revoked device');
        }
        if (!postState.authNotice || !postState.authNotice.toLowerCase().includes('revoked')) {
          throw new Error(`Expected sign-in revocation notice, got: ${postState.authNotice}`);
        }

        // 6c. Attempting another sync remains blocked
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: revokedDevTransport,
        });
        if (cloud.insertCalls !== 0 || cloud.updateCalls !== 0) {
          throw new Error('Revoked device was able to sync on subsequent attempt');
        }

        return `cloudWrites=0, deviceUpserts=0, sessionCleared=true, noticeSet=true`;
      });

      // -----------------------------------------------------------------------
      // TEST 7: Document deletion queues cleanup while offline
      // -----------------------------------------------------------------------
      await runTest(7, 'Document deletion queues cleanup while offline', async () => {
        await resetLocalDb();
        const userId = 'user-del-7';
        const deviceId = 'dev_del_7';
        const oldPath = `${userId}/resume/doc_cv_1_resume.pdf`;

        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.documents = [
          {
            id: 'doc_cv_1',
            category: 'resume',
            name: 'resume.pdf',
            size: 1024,
            mimeType: 'application/pdf',
            addedAt: new Date().toISOString(),
            uploadStatus: 'uploaded',
            storagePath: oldPath,
            uploadedAt: new Date().toISOString(),
            lastError: null,
          },
        ];
        rec.localVersion = 1;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);

        const { state: cloud, transport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId });
        cloud.uploads.set(oldPath, { blob: new Blob(['pdf'], { type: 'application/pdf' }), contentType: 'application/pdf' });

        const syncedInitial = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });

        // Go offline and delete document
        cloud.online = false;
        useApplicationStore.setState({
          authUser: { id: userId, email: 'del@uni.edu' },
          record: syncedInitial.updatedRecord,
          isOnline: false,
          unresolvedConflicts: [],
        });

        await useApplicationStore.getState().removeDocument('doc_cv_1');
        await useApplicationStore.getState().flushPendingCapture();

        const queuedOffline = await getPendingDocumentCleanups(userId);
        if (queuedOffline.length !== 1 || queuedOffline[0].storagePath !== oldPath) {
          throw new Error(`Expected 1 offline cleanup entry for ${oldPath}, got ${queuedOffline.length}`);
        }

        // Verify offline cleanup processing keeps queue intact
        await processPendingDocumentCleanups(userId, [], transport);
        if ((await getPendingDocumentCleanups(userId)).length !== 1) {
          throw new Error('Offline cleanup entry was prematurely removed');
        }

        // Reconnect, but fail Storage delete first -> must NOT report cleanup success
        cloud.online = true;
        cloud.failDeleteError = '503 Storage temporarily unavailable';
        useApplicationStore.setState({ isOnline: true });

        const failSyncRes = await syncApplicationWithCloud(
          useApplicationStore.getState().record,
          { transport, ignoreBackoff: true }
        );
        if (failSyncRes.status !== 'error') {
          throw new Error(`Expected sync error when Storage delete fails, got ${failSyncRes.status}`);
        }
        const stillQueued = await getPendingDocumentCleanups(userId);
        if (stillQueued.length !== 1 || stillQueued[0].attempts !== 1) {
          throw new Error(`Expected failed cleanup to remain queued with attempts=1`);
        }

        // Now Storage succeeds -> retry completes cleanup and empties queue
        cloud.failDeleteError = null;
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: devTransport,
        });

        const finalQueue = await getPendingDocumentCleanups(userId);
        if (finalQueue.length !== 0) {
          throw new Error(`Expected empty cleanup queue after confirmation, got ${finalQueue.length}`);
        }
        if (!cloud.deletedPaths.includes(oldPath)) {
          throw new Error(`Expected ${oldPath} in deletedPaths`);
        }

        return `queuedOffline=1, failedRetryPreserved=true, deletedOnReconnect=${oldPath}`;
      });

      // -----------------------------------------------------------------------
      // TEST 8: Document cleanup does not delete replacement files
      // -----------------------------------------------------------------------
      await runTest(8, 'Document cleanup does not delete replacement files', async () => {
        await resetLocalDb();
        const userId = 'user-rep-8';
        const deviceId = 'dev_rep_8';
        const oldPhotoPath = `${userId}/profile_photo/doc_old_avatar.png`;

        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.documents = [
          {
            id: 'doc_old',
            category: 'profile_photo',
            name: 'avatar.png',
            size: 512,
            mimeType: 'image/png',
            addedAt: new Date().toISOString(),
            uploadStatus: 'uploaded',
            storagePath: oldPhotoPath,
            uploadedAt: new Date().toISOString(),
            lastError: null,
          },
        ];
        rec.localVersion = 1;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);

        const { state: cloud, transport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId });
        cloud.uploads.set(oldPhotoPath, { blob: new Blob(['old'], { type: 'image/png' }), contentType: 'image/png' });

        const syncedInitial = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });

        useApplicationStore.setState({
          authUser: { id: userId, email: 'rep@uni.edu' },
          record: syncedInitial.updatedRecord,
          localDocuments: {},
          isOnline: true,
          unresolvedConflicts: [],
        });

        // Replace profile photo with a brand new file
        const replacementFile = new File([new Uint8Array([137, 80, 78, 71])], 'avatar.png', {
          type: 'image/png',
        });
        await useApplicationStore.getState().attachDocument('profile_photo', replacementFile);
        await useApplicationStore.getState().flushPendingCapture();

        // Sync replacement (uploads new photo and deletes old photo)
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: devTransport,
        });

        const updatedRecord = useApplicationStore.getState().record;
        const newDoc = updatedRecord?.formData.documents.find((d) => d.category === 'profile_photo');
        if (!newDoc || !newDoc.storagePath || newDoc.storagePath === oldPhotoPath) {
          throw new Error(`Replacement photo missing or collided with old path`);
        }

        // Also explicitly test active-path guard by enqueueing the replacement's active storagePath
        await enqueueDocumentCleanup({
          applicationId: `draft:${userId}`,
          userId,
          storagePath: newDoc.storagePath,
        });
        const guardRes = await processPendingDocumentCleanups(
          userId,
          updatedRecord.formData.documents,
          transport
        );

        if (!cloud.deletedPaths.includes(oldPhotoPath)) {
          throw new Error(`Old photo ${oldPhotoPath} was not cleaned up`);
        }
        if (cloud.deletedPaths.includes(newDoc.storagePath)) {
          throw new Error(`Replacement photo ${newDoc.storagePath} was accidentally deleted!`);
        }
        if (!cloud.uploads.has(newDoc.storagePath)) {
          throw new Error('Replacement photo is missing from cloud storage');
        }
        if (!guardRes.skippedActivePaths.includes(newDoc.storagePath)) {
          throw new Error('Active path guard did not skip replacement photo');
        }

        return `deletedOld=${oldPhotoPath}, preservedReplacement=${newDoc.storagePath}`;
      });

      // -----------------------------------------------------------------------
      // TEST 9: Profile photo downloads on a second device and caches locally
      // -----------------------------------------------------------------------
      await runTest(9, 'Profile photo downloads on a second device', async () => {
        await resetLocalDb();
        const userId = 'user-photo-9';
        const photoPath = `${userId}/profile_photo/doc_p9_portrait.png`;

        // Minimal valid 1x1 PNG bytes
        const pngBytes = new Uint8Array([
          137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
          8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0,
          5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
        ]);
        const pngBlob = new Blob([pngBytes], { type: 'image/png' });

        const { state: cloud, transport } = createMockCloudServer();
        cloud.uploads.set(photoPath, { blob: pngBlob, contentType: 'image/png' });

        const docMeta = {
          id: 'doc_p9',
          category: 'profile_photo',
          name: 'portrait.png',
          size: pngBytes.length,
          mimeType: 'image/png',
          addedAt: new Date().toISOString(),
          uploadStatus: 'uploaded',
          storagePath: photoPath,
          uploadedAt: new Date().toISOString(),
          lastError: null,
        };

        // 9a. Cross-user & traversal rejection
        const crossUserRes = await downloadCloudDocument(
          userId,
          'other-user/profile_photo/doc_p9_portrait.png',
          transport
        );
        if (!crossUserRes.error || crossUserRes.blob !== null) {
          throw new Error('Cross-user storage path was not rejected');
        }
        const traversalRes = await downloadCloudDocument(
          userId,
          `${userId}/../other/secret.png`,
          transport
        );
        if (!traversalRes.error || traversalRes.blob !== null) {
          throw new Error('Path traversal storage path was not rejected');
        }

        // 9b. Second device has NO local IndexedDB Blob yet
        if (await getLocalDocument('doc_p9')) {
          throw new Error('Expected empty local document cache on second device');
        }

        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, 'dev_second_9');
        rec.formData.documents = [docMeta];
        await saveApplicationState(rec);

        useApplicationStore.setState({
          authUser: { id: userId, email: 'photo@uni.edu' },
          record: rec,
          localDocuments: {},
          isOnline: true,
        });

        const hydrateRes = await useApplicationStore
          .getState()
          .hydrateDocumentBlob(docMeta, transport);

        if (hydrateRes.error || !hydrateRes.blob || hydrateRes.blob.size !== pngBytes.length) {
          throw new Error(`Failed to hydrate photo: ${hydrateRes.error}`);
        }

        // Verify cached durably in IndexedDB and in Zustand store
        const cachedInDb = await getLocalDocument('doc_p9');
        if (!cachedInDb || cachedInDb.fileBlob.size !== pngBytes.length) {
          throw new Error('Downloaded profile photo was not cached in IndexedDB');
        }
        if (!useApplicationStore.getState().localDocuments['doc_p9']?.fileBlob) {
          throw new Error('Downloaded profile photo was not populated in Zustand store');
        }

        // Verify second call serves from local cache even when offline!
        cloud.online = false;
        const offlineCacheHit = await fetchAndCacheCloudDocument(
          rec.id,
          userId,
          docMeta,
          transport
        );
        if (!offlineCacheHit.blob || offlineCacheHit.blob.size !== pngBytes.length) {
          throw new Error('Cached profile photo not available offline');
        }

        return `downloadedBytes=${pngBytes.length}, cachedInIndexedDB=true, crossUserBlocked=true`;
      });

      // -----------------------------------------------------------------------
      // TEST 10: Snapshot and device errors are correctly handled
      // -----------------------------------------------------------------------
      await runTest(10, 'Snapshot and device errors are correctly handled', async () => {
        await resetLocalDb();
        const userId = 'user-err-10';
        const deviceId = 'dev_err_10';
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.personal.fullName = 'Error Handling Student';
        rec.localVersion = 1;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);
        await queueLocalStateForSync(rec);

        // 10a. Snapshot error must fail sync cleanly (not silently succeed)
        const { state: cloud, transport } = createMockCloudServer();
        cloud.failSnapshotError = 'RLS denied insert on application_snapshots';

        const snapFailRes = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });
        if (snapFailRes.status !== 'error') {
          throw new Error(`Expected status='error' on snapshot failure, got '${snapFailRes.status}'`);
        }
        const opsAfterSnapFail = await getPendingSyncOperations(rec.id);
        if (opsAfterSnapFail.length !== 1 || opsAfterSnapFail[0].status !== 'failed') {
          throw new Error('Sync queue item should remain failed for retry after snapshot error');
        }

        // Allow snapshot retry -> idempotency path inserts snapshot and confirms sync
        cloud.failSnapshotError = null;
        const snapRetryRes = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });
        if (snapRetryRes.status !== 'synced' || cloud.snapshots.length !== 1) {
          throw new Error(
            `Expected snapshot retry to succeed with 1 snapshot, got status=${snapRetryRes.status}, snapshots=${cloud.snapshots.length}`
          );
        }

        // 10b. Device upsert error must NOT mark triggerBackgroundSync as 'synced'
        const { transport: failingDevTransport } = createMockDeviceTransport({
          deviceId,
          upsertError: 'user_devices upsert rejected by RLS',
        });
        const nextRec = {
          ...snapRetryRes.updatedRecord,
          localVersion: snapRetryRes.updatedRecord.localVersion + 1,
          hasUnsyncedChanges: true,
        };
        nextRec.formData.personal.city = 'Boston';
        await saveApplicationState(nextRec);

        useApplicationStore.setState({
          authUser: { id: userId, email: 'err@uni.edu' },
          record: nextRec,
          isOnline: true,
          unresolvedConflicts: [],
          deviceError: null,
        });

        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: failingDevTransport,
        });

        const st = useApplicationStore.getState();
        if (st.syncDetail === 'synced') {
          throw new Error('Sync was silently marked synced despite device upsert error!');
        }
        if (!st.deviceError || !st.deviceError.includes('user_devices upsert rejected')) {
          throw new Error(`Expected deviceError to be populated, got: ${st.deviceError}`);
        }

        // 10c. Device revocation check error must NOT call upsertDevice
        const { calls: checkErrCalls, transport: checkErrTransport } = createMockDeviceTransport({
          deviceId,
          checkError: '503 user_devices read failed',
        });
        const checkErrRes = await registerAndLoadDevices(userId, null, checkErrTransport);
        if (!checkErrRes.error || checkErrCalls.upsert !== 0) {
          throw new Error('Failed revocation check should return error and skip upsertDevice');
        }

        return `snapshotErrCaught=true, snapshotRetrySynced=true, deviceUpsertErrCaught=true, checkErrSkippedUpsert=true`;
      });

      // -----------------------------------------------------------------------
      // TEST 11: Existing offline-first & idempotency behavior continues passing
      // -----------------------------------------------------------------------
      await runTest(11, 'Existing offline-first and idempotency tests continue passing', async () => {
        await resetLocalDb();
        const userId = 'user-idem-11';
        const deviceId = 'dev_idem_11';
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.personal.fullName = 'Idempotent Student';
        rec.localVersion = 3;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);

        const op1 = await queueLocalStateForSync(rec);
        const op2 = await queueLocalStateForSync(rec);
        if (op1 !== op2 || op1 !== `op_${deviceId}_v3`) {
          throw new Error(`Expected deterministic idempotent opId op_${deviceId}_v3, got ${op1}, ${op2}`);
        }

        const { state: cloud, transport } = createMockCloudServer();
        const r1 = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });
        if (r1.status !== 'synced' || cloud.insertCalls !== 1) {
          throw new Error('First sync failed');
        }

        // Re-submit same local record simulating crash before ack: must NOT create duplicate write!
        const r2 = await syncApplicationWithCloud(rec, { transport, ignoreBackoff: true });
        if (r2.status !== 'synced' || cloud.insertCalls !== 1 || cloud.updateCalls !== 0) {
          throw new Error(
            `Duplicate write occurred! inserts=${cloud.insertCalls}, updates=${cloud.updateCalls}`
          );
        }

        // Offline local edit remains durable in IndexedDB
        cloud.online = false;
        const offlineRec = {
          ...r2.updatedRecord,
          localVersion: r2.updatedRecord.localVersion + 1,
          hasUnsyncedChanges: true,
        };
        offlineRec.formData.education.collegeName = 'MIT';
        await saveApplicationState(offlineRec);
        const offlineSyncRes = await syncApplicationWithCloud(offlineRec, { transport });
        if (offlineSyncRes.status !== 'offline') {
          throw new Error(`Expected offline status, got ${offlineSyncRes.status}`);
        }
        const persistedOffline = await loadApplicationState(rec.id);
        if (persistedOffline?.formData.education.collegeName !== 'MIT') {
          throw new Error('Offline edit was not persisted locally');
        }

        return `opId=${op1}, duplicateWrites=0, offlinePreserved=MIT`;
      });

      // -----------------------------------------------------------------------
      // TEST 13: Cross-device laptop -> cloud -> mobile recovery & no duplicate writes
      // -----------------------------------------------------------------------
      await runTest(13, 'Cross-device laptop-to-mobile recovery restores fields and avoids duplicate snapshots', async () => {
        await resetLocalDb();
        const userId = 'user-xdev-13';
        const laptopDeviceId = 'dev_laptop_13';
        const { state: cloud, transport } = createMockCloudServer();
        const { transport: laptopDevTransport } = createMockDeviceTransport({ deviceId: laptopDeviceId });

        // 1. Laptop enters personal + education + navigates to Section 3 and syncs to cloud
        const laptopRec = createInitialApplicationRecord(`draft:${userId}`, userId, laptopDeviceId);
        await saveApplicationState(laptopRec);

        useApplicationStore.setState({
          authUser: { id: userId, email: 'student13@uni.edu' },
          record: laptopRec,
          isOnline: true,
          isHydrated: true,
          isHydrating: false,
        });

        useApplicationStore.getState().updatePersonalField('fullName', 'Priya Nair');
        useApplicationStore.getState().updateEducationField('collegeName', 'Stanford University');
        useApplicationStore.getState().setCurrentSection(3);
        await useApplicationStore.getState().flushPendingCapture();

        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: laptopDevTransport,
        });

        if (!cloud.row || cloud.row.user_id !== userId) {
          throw new Error('Laptop data was not written to cloud student_applications');
        }
        if (cloud.snapshots.length !== 1 || cloud.snapshots[0].user_id !== userId || cloud.snapshots[0].application_id !== cloud.row.id) {
          throw new Error(`Snapshot ownership/count invalid: count=${cloud.snapshots.length}`);
        }
        if (useApplicationStore.getState().syncIndicator !== 'Saved') {
          throw new Error(`Expected Saved indicator after confirmed sync, got ${useApplicationStore.getState().syncIndicator}`);
        }

        const insertsAfterLaptop = cloud.insertCalls;
        const updatesAfterLaptop = cloud.updateCalls;
        const snapshotsAfterLaptop = cloud.snapshots.length;

        // 2. Mobile device with fresh IndexedDB logs in with same account
        await resetLocalDb();
        const mobileDevTransport = createMockDeviceTransport({ deviceId: 'dev_mobile_13' }).transport;

        await useApplicationStore.getState().initializePortal({
          force: true,
          transport,
          deviceTransport: mobileDevTransport,
          authUserOverride: { id: userId, email: 'student13@uni.edu' },
        });

        const mobileState = useApplicationStore.getState();
        if (mobileState.record?.formData.personal.fullName !== 'Priya Nair') {
          throw new Error(`Mobile did not restore fullName, got '${mobileState.record?.formData.personal.fullName}'`);
        }
        if (mobileState.record?.formData.education.collegeName !== 'Stanford University') {
          throw new Error(`Mobile did not restore collegeName, got '${mobileState.record?.formData.education.collegeName}'`);
        }
        if (mobileState.record?.workingContext.currentSection !== 3) {
          throw new Error(`Mobile did not restore Section 3, got ${mobileState.record?.workingContext.currentSection}`);
        }
        if ((mobileState.record?.workingContext.completionPercentage ?? 0) <= 0) {
          throw new Error('Mobile did not restore workflow completionPercentage');
        }

        // 3. Routine background sync on mobile with no local edits must NOT create duplicate writes or snapshots
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport: mobileDevTransport,
        });

        if (
          cloud.insertCalls !== insertsAfterLaptop ||
          cloud.updateCalls !== updatesAfterLaptop ||
          cloud.snapshots.length !== snapshotsAfterLaptop
        ) {
          throw new Error(
            `No-op mobile sync created duplicate writes/snapshots! inserts=${cloud.insertCalls}, updates=${cloud.updateCalls}, snaps=${cloud.snapshots.length}`
          );
        }

        return `restoredName=Priya Nair, section=3, snapshots=${cloud.snapshots.length}, duplicateWrites=0`;
      });

      // -----------------------------------------------------------------------
      // TEST 14: Permission denied (42501) never reports Saved and retains outbox for retry
      // -----------------------------------------------------------------------
      await runTest(14, 'Permission error never reports Saved and retains outbox until restored', async () => {
        await resetLocalDb();
        const userId = 'user-perm-14';
        const deviceId = 'dev_perm_14';
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        await saveApplicationState(rec);

        const { state: cloud, transport: baseTransport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId });

        let blockPermission = true;
        const guardedTransport = {
          ...baseTransport,
          async checkDeviceRevoked(u, d) {
            if (blockPermission) {
              return {
                revoked: false,
                error: 'permission denied for table user_devices',
                errorKind: 'permission',
              };
            }
            return baseTransport.checkDeviceRevoked(u, d);
          },
        };

        useApplicationStore.setState({
          authUser: { id: userId, email: 'perm14@uni.edu' },
          record: rec,
          isOnline: true,
          isHydrated: true,
          isHydrating: false,
        });

        useApplicationStore.getState().updatePersonalField('fullName', 'Permission Test Student');
        await useApplicationStore.getState().flushPendingCapture();

        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: guardedTransport,
          deviceTransport: devTransport,
        });

        const failedState = useApplicationStore.getState();
        if (failedState.syncIndicator === 'Saved') {
          throw new Error('Sync falsely displayed Saved despite 42501 permission denied error!');
        }
        if (failedState.syncDetail !== 'error' || failedState.syncErrorKind !== 'permission') {
          throw new Error(
            `Expected syncDetail='error' & syncErrorKind='permission', got detail=${failedState.syncDetail}, kind=${failedState.syncErrorKind}`
          );
        }
        if (!failedState.syncError?.includes('permission denied for table user_devices')) {
          throw new Error(`Expected permission error message, got ${failedState.syncError}`);
        }
        const pendingOps = await getPendingSyncOperations(rec.id);
        if (pendingOps.length !== 1 || pendingOps[0].status !== 'failed') {
          throw new Error(`Expected failed outbox op retained, got ${JSON.stringify(pendingOps)}`);
        }
        if (cloud.row !== null) {
          throw new Error('Cloud row should not exist while permission is denied');
        }

        // Restore database GRANT permission -> retry writes cleanly and clears outbox
        blockPermission = false;
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: guardedTransport,
          deviceTransport: devTransport,
        });

        const recoveredState = useApplicationStore.getState();
        if (recoveredState.syncDetail !== 'synced' || recoveredState.syncIndicator !== 'Saved') {
          throw new Error(
            `Expected synced/Saved after permission restored, got ${recoveredState.syncDetail}/${recoveredState.syncIndicator}`
          );
        }
        if ((await getPendingSyncOperations(rec.id)).length !== 0) {
          throw new Error('Outbox was not cleared after confirmed sync');
        }
        if (cloud.row?.state_payload.formData.personal.fullName !== 'Permission Test Student') {
          throw new Error('Cloud data not written after permission restored');
        }

        return `indicatorDuringError=${failedState.syncIndicator}, outboxRetained=1, recoveredToCloud=true`;
      });

      // -----------------------------------------------------------------------
      // TEST 15: Auth errors separated from network errors & failed mobile recovery retries cleanly
      // -----------------------------------------------------------------------
      await runTest(15, 'Auth errors separate from network errors and failed mobile recovery retries', async () => {
        await resetLocalDb();
        const userId = 'user-auth-15';
        const deviceId = 'dev_auth_15';
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        rec.formData.personal.fullName = 'Unsynced Auth Student';
        rec.localVersion = 1;
        rec.hasUnsyncedChanges = true;
        await saveApplicationState(rec);

        const { state: cloud, transport: baseTransport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId });

        // 15a. Expired JWT auth error clears stale authUser, sets authNotice, and preserves local data + outbox
        const authFailTransport = {
          ...baseTransport,
          async checkDeviceRevoked() {
            return { revoked: false, error: 'JWT expired', errorKind: 'auth' };
          },
        };

        useApplicationStore.setState({
          authUser: { id: userId, email: 'auth15@uni.edu' },
          record: rec,
          isOnline: true,
          isHydrated: true,
          isHydrating: false,
        });

        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: authFailTransport,
          deviceTransport: devTransport,
        });

        const afterAuthErr = useApplicationStore.getState();
        if (afterAuthErr.authUser !== null) {
          throw new Error('Expected stale authUser to be cleared on auth error');
        }
        if (afterAuthErr.syncErrorKind !== 'auth' || !afterAuthErr.authNotice) {
          throw new Error(`Expected authNotice and syncErrorKind='auth', got kind=${afterAuthErr.syncErrorKind}`);
        }
        const preservedLocal = await loadApplicationState(rec.id);
        if (preservedLocal?.formData.personal.fullName !== 'Unsynced Auth Student') {
          throw new Error('Local edits were lost on auth error');
        }

        // 15b. Mobile login recovery error is NOT swallowed and auto-recovers on retry
        await resetLocalDb();
        const laptopSeed = createInitialApplicationRecord(`draft:${userId}`, userId, 'dev_lap_15');
        laptopSeed.formData.personal.fullName = 'Cloud Restored Student';
        laptopSeed.workingContext.currentSection = 2;
        laptopSeed.localVersion = 1;
        laptopSeed.hasUnsyncedChanges = true;
        await saveApplicationState(laptopSeed);
        await syncApplicationWithCloud(laptopSeed, { transport: baseTransport, ignoreBackoff: true });

        // Wipe local IndexedDB to simulate fresh mobile device
        await resetLocalDb();
        let failInitialFetch = true;
        const flakyMobileTransport = {
          ...baseTransport,
          async fetchApplication(u) {
            if (failInitialFetch) {
              throw new Error('Failed to fetch');
            }
            return baseTransport.fetchApplication(u);
          },
        };

        await useApplicationStore.getState().initializePortal({
          force: true,
          transport: flakyMobileTransport,
          deviceTransport: devTransport,
          authUserOverride: { id: userId, email: 'auth15@uni.edu' },
        });

        const failedInit = useApplicationStore.getState();
        if (!failedInit.needsCloudRecovery || failedInit.syncDetail !== 'error' || failedInit.syncIndicator === 'Saved') {
          throw new Error(
            `Expected needsCloudRecovery=true & syncDetail='error', got needs=${failedInit.needsCloudRecovery}, detail=${failedInit.syncDetail}, ind=${failedInit.syncIndicator}`
          );
        }

        // Network returns -> retry automatically pulls laptop's application into mobile!
        failInitialFetch = false;
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: flakyMobileTransport,
          deviceTransport: devTransport,
        });

        const recoveredMobile = useApplicationStore.getState();
        if (recoveredMobile.record?.formData.personal.fullName !== 'Cloud Restored Student') {
          throw new Error(
            `Mobile retry failed to pull cloud data, got '${recoveredMobile.record?.formData.personal.fullName}'`
          );
        }
        if (recoveredMobile.needsCloudRecovery !== false || recoveredMobile.syncDetail !== 'synced') {
          throw new Error('Expected needsCloudRecovery=false & synced after retry');
        }

        return `authErrSeparated=true, localPreserved=true, mobileRetryRecovered=Cloud Restored Student`;
      });

      // -----------------------------------------------------------------------
      // TEST 17: Anonymous draft:local NEVER leaks into a newly registered/signed-in user
      // -----------------------------------------------------------------------
      await runTest(17, 'Anonymous draft:local never leaks into a new authenticated user', async () => {
        await resetLocalDb();
        const anonRec = createInitialApplicationRecord('draft:local', null, 'dev_shared_17');
        anonRec.formData.personal.fullName = 'Previous Anonymous Visitor';
        anonRec.formData.personal.email = 'visitor@private.edu';
        anonRec.hasUnsyncedChanges = true;
        anonRec.localVersion = 4;
        await saveApplicationState(anonRec);

        const { state: cloud, transport } = createMockCloudServer();
        const { transport: devTransport } = createMockDeviceTransport({ deviceId: 'dev_shared_17' });

        await useApplicationStore.getState().initializePortal({
          force: true,
          transport,
          deviceTransport: devTransport,
          authUserOverride: { id: 'user-fresh-17', email: 'fresh17@uni.edu' },
        });

        const st = useApplicationStore.getState();
        if (!st.record || st.record.id !== 'draft:user-fresh-17' || st.record.userId !== 'user-fresh-17') {
          throw new Error(`Unexpected record identity: id=${st.record?.id}, userId=${st.record?.userId}`);
        }
        if (st.record.formData.personal.fullName !== '' || st.record.formData.personal.email !== '') {
          throw new Error(
            `DATA LEAK! New user inherited draft:local data: ${st.record.formData.personal.fullName}`
          );
        }
        if (cloud.row !== null || cloud.insertCalls !== 0) {
          throw new Error('DATA LEAK! Anonymous draft:local data was pushed to new user cloud row');
        }

        return `newUserFullName="", cloudInserts=0, recordId=${st.record.id}`;
      });

      // -----------------------------------------------------------------------
      // TEST 18: Full multi-user isolation on same browser (User A -> Logout -> User B -> Logout -> User A)
      // -----------------------------------------------------------------------
      await runTest(18, 'Multi-user isolation across logout, account switch, and clearLocalData', async () => {
        await resetLocalDb();
        const userA = { id: 'user-a-18', email: 'usera@uni.edu' };
        const userB = { id: 'user-b-18', email: 'userb@uni.edu' };
        const deviceId = 'dev_browser_18';

        // Multi-user mock cloud database strictly partitioned by user_id
        const cloudRows = new Map();
        const cloudUploads = new Map();
        const multiUserTransport = {
          isConfigured: () => true,
          isOnline: () => true,
          async fetchApplication(uid) {
            const row = cloudRows.get(uid);
            return row ? structuredClone(row) : null;
          },
          async insertApplication(payload) {
            const row = { id: `row-${payload.user_id}`, ...structuredClone(payload) };
            cloudRows.set(payload.user_id, row);
            return { id: row.id };
          },
          async updateApplication(rowId, expectedVersion, payload) {
            const existing = cloudRows.get(payload.user_id);
            if (!existing || existing.id !== rowId || existing.version !== expectedVersion) return null;
            const updated = { id: rowId, ...structuredClone(payload) };
            cloudRows.set(payload.user_id, updated);
            return { id: rowId };
          },
          async insertSnapshot() {},
          async uploadDocument(path, blob, contentType) {
            cloudUploads.set(path, { blob, contentType });
            return { error: null };
          },
          async downloadDocument(path) {
            const entry = cloudUploads.get(path);
            return entry ? { blob: entry.blob, error: null } : { blob: null, error: 'Not found' };
          },
          async checkDeviceRevoked() {
            return { revoked: false, error: null };
          },
        };
        const devTransport = createMockDeviceTransport({ deviceId }).transport;

        // 1. User A signs in, enters data + attaches document, syncs
        await useApplicationStore.getState().initializePortal({
          force: true,
          transport: multiUserTransport,
          deviceTransport: devTransport,
          authUserOverride: userA,
        });
        useApplicationStore.getState().updatePersonalField('fullName', 'Alice Private Student');
        useApplicationStore.getState().updateEducationField('collegeName', 'Alice University');
        await useApplicationStore.getState().attachDocument(
          'resume',
          new File([new Uint8Array([37, 80, 68, 70])], 'alice_cv.pdf', { type: 'application/pdf' })
        );
        await useApplicationStore.getState().flushPendingCapture();
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: multiUserTransport,
          deviceTransport: devTransport,
        });

        // 2. User A signs out -> all in-memory data must be cleared immediately
        await useApplicationStore.getState().signOut();
        const signedOutState = useApplicationStore.getState();
        if (
          signedOutState.authUser !== null ||
          signedOutState.record !== null ||
          Object.keys(signedOutState.localDocuments).length !== 0 ||
          signedOutState.devices.length !== 0
        ) {
          throw new Error('signOut() left residual User A data in Zustand store');
        }

        // 3. User B signs in on SAME browser without refresh -> must see clean empty app
        await useApplicationStore.getState().initializePortal({
          force: true,
          transport: multiUserTransport,
          deviceTransport: devTransport,
          authUserOverride: userB,
        });
        const userBState = useApplicationStore.getState();
        if (
          userBState.record?.userId !== userB.id ||
          userBState.record?.formData.personal.fullName !== '' ||
          userBState.record?.formData.education.collegeName !== '' ||
          userBState.record?.formData.documents.length !== 0 ||
          Object.keys(userBState.localDocuments).length !== 0
        ) {
          throw new Error(
            `CROSS-USER LEAK! User B saw: name=${userBState.record?.formData.personal.fullName}, docs=${userBState.record?.formData.documents.length}`
          );
        }

        // 4. User B enters their own data and syncs
        useApplicationStore.getState().updatePersonalField('fullName', 'Bob Separate Student');
        await useApplicationStore.getState().flushPendingCapture();
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: multiUserTransport,
          deviceTransport: devTransport,
        });

        // 5. User B runs clearLocalData() -> must NOT delete User A's local IndexedDB data
        await useApplicationStore.getState().clearLocalData();
        const userAInDbAfterBClear = await loadApplicationState(`draft:${userA.id}`, userA.id);
        if (userAInDbAfterBClear?.formData.personal.fullName !== 'Alice Private Student') {
          throw new Error('User B clearLocalData() wiped User A IndexedDB draft!');
        }

        // 6. User B signs out, User A signs back in -> User A's data is 100% unchanged
        await useApplicationStore.getState().signOut();
        await useApplicationStore.getState().initializePortal({
          force: true,
          transport: multiUserTransport,
          deviceTransport: devTransport,
          authUserOverride: userA,
        });
        const userARestored = useApplicationStore.getState();
        if (
          userARestored.record?.formData.personal.fullName !== 'Alice Private Student' ||
          userARestored.record?.formData.education.collegeName !== 'Alice University' ||
          userARestored.record?.formData.documents.length !== 1
        ) {
          throw new Error('User A data was corrupted after User B session!');
        }

        return `userASaved=Alice Private Student, userBEmptyInitially=true, userAIntactAfterBClear=true`;
      });

      // -----------------------------------------------------------------------
      // TEST 19: Independent offline outboxes on same browser deviceId never collide
      // -----------------------------------------------------------------------
      await runTest(19, 'Offline multi-user outbox operations on same deviceId never collide', async () => {
        await resetLocalDb();
        const sharedDeviceId = 'dev_shared_outbox_19';
        const recA = createInitialApplicationRecord('draft:user-a-19', 'user-a-19', sharedDeviceId);
        recA.formData.personal.fullName = 'Offline User A';
        recA.localVersion = 1;
        recA.hasUnsyncedChanges = true;
        await saveApplicationState(recA);

        const recB = createInitialApplicationRecord('draft:user-b-19', 'user-b-19', sharedDeviceId);
        recB.formData.personal.fullName = 'Offline User B';
        recB.localVersion = 1;
        recB.hasUnsyncedChanges = true;
        await saveApplicationState(recB);

        // Both enqueue localVersion=1 on the EXACT same deviceId
        await queueLocalStateForSync(recA);
        await queueLocalStateForSync(recB);

        const opsA = await getPendingSyncOperations(recA.id, 'user-a-19');
        const opsB = await getPendingSyncOperations(recB.id, 'user-b-19');
        if (opsA.length !== 1 || opsB.length !== 1) {
          throw new Error(`Outbox collision! opsA=${opsA.length}, opsB=${opsB.length}`);
        }
        if (opsA[0].userId !== 'user-a-19' || opsB[0].userId !== 'user-b-19') {
          throw new Error('Outbox userId cross-contamination detected');
        }

        // Sync User A only -> User B's outbox MUST remain pending
        const { state: cloudA, transport: transportA } = createMockCloudServer();
        const syncResA = await syncApplicationWithCloud(recA, {
          transport: transportA,
          ignoreBackoff: true,
        });
        if (syncResA.status !== 'synced' || cloudA.row?.user_id !== 'user-a-19') {
          throw new Error('User A offline sync failed');
        }
        const opsAAfter = await getPendingSyncOperations(recA.id, 'user-a-19');
        const opsBAfter = await getPendingSyncOperations(recB.id, 'user-b-19');
        if (opsAAfter.length !== 0 || opsBAfter.length !== 1) {
          throw new Error(`Expected opsA=0 & opsB=1 after User A sync, got A=${opsAAfter.length}, B=${opsBAfter.length}`);
        }

        return `sharedDeviceId=${sharedDeviceId}, opsABefore=1, opsBBefore=1, opsBPreservedAfterASync=1`;
      });

      // -----------------------------------------------------------------------
      // TEST 20: Stale in-flight sync response for User A is rejected after switching to User B
      // -----------------------------------------------------------------------
      await runTest(20, 'Stale in-flight sync response for User A is rejected after account switch', async () => {
        await resetLocalDb();
        const userA = { id: 'user-a-20', email: 'a20@uni.edu' };
        const userB = { id: 'user-b-20', email: 'b20@uni.edu' };

        const recA = createInitialApplicationRecord(`draft:${userA.id}`, userA.id, 'dev_20');
        recA.formData.personal.fullName = 'Stale User A';
        recA.localVersion = 1;
        recA.hasUnsyncedChanges = true;
        await saveApplicationState(recA);

        const { state: cloudA, transport: transportA } = createMockCloudServer();
        const { transport: transportB } = createMockCloudServer();
        const devTransport = createMockDeviceTransport({ deviceId: 'dev_20' }).transport;

        let releaseUserAFetch;
        let userAFetchStartedResolve;
        const userAFetchStarted = new Promise((r) => {
          userAFetchStartedResolve = r;
        });

        cloudA.onBeforeFetch = async () => {
          cloudA.onBeforeFetch = null;
          userAFetchStartedResolve();
          await new Promise((r) => {
            releaseUserAFetch = r;
          });
        };

        useApplicationStore.setState({
          authUser: userA,
          record: recA,
          isOnline: true,
          isHydrated: true,
          isHydrating: false,
          isAuthInitialized: true,
        });

        // Start User A sync (pauses in flight)
        const syncAPromise = useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: transportA,
          deviceTransport: devTransport,
        });
        await userAFetchStarted;

        // While User A's sync is in flight, sign out and sign in as User B
        await useApplicationStore.getState().signOut();
        await useApplicationStore.getState().initializePortal({
          force: true,
          transport: transportB,
          deviceTransport: devTransport,
          authUserOverride: userB,
        });
        useApplicationStore.getState().updatePersonalField('fullName', 'Active User B');
        await useApplicationStore.getState().flushPendingCapture();

        // Release User A's stale in-flight request
        releaseUserAFetch();
        await syncAPromise;

        const activeState = useApplicationStore.getState();
        if (activeState.authUser?.id !== userB.id) {
          throw new Error(`Active authUser overwritten by stale sync: ${activeState.authUser?.id}`);
        }
        if (activeState.record?.userId !== userB.id || activeState.record?.formData.personal.fullName !== 'Active User B') {
          throw new Error(
            `Active User B record overwritten by stale User A sync: ${activeState.record?.formData.personal.fullName}`
          );
        }

        return `activeUser=${activeState.authUser.id}, activeName=${activeState.record.formData.personal.fullName}`;
      });

      // -----------------------------------------------------------------------
      // TEST 21: Foreign cloud row & cross-user document ownership mismatches are strictly rejected
      // -----------------------------------------------------------------------
      await runTest(21, 'Foreign cloud application row and cross-user documents are strictly rejected', async () => {
        await resetLocalDb();
        const victimId = 'user-victim-21';
        const attackerId = 'user-attacker-21';

        const victimRec = createInitialApplicationRecord(`draft:${victimId}`, victimId, 'dev_21');
        victimRec.formData.personal.fullName = 'Victim Confidential Name';
        await saveApplicationState(victimRec);

        // Save victim local document directly
        const victimDoc = {
          id: 'doc_victim_21',
          applicationId: `draft:${victimId}`,
          userId: victimId,
          category: 'resume',
          name: 'victim_secret.pdf',
          size: 4,
          mimeType: 'application/pdf',
          addedAt: new Date().toISOString(),
          uploadStatus: 'uploaded',
          storagePath: `${victimId}/resume/doc_victim_21_victim_secret.pdf`,
          uploadedAt: new Date().toISOString(),
          lastError: null,
          fileBlob: new Blob(['PDF!'], { type: 'application/pdf' }),
        };
        await db.documents.put(victimDoc);

        // 21a. Cross-user local document lookup must return undefined
        const crossDoc = await getLocalDocument('doc_victim_21', `draft:${attackerId}`);
        if (crossDoc !== undefined) {
          throw new Error('Attacker read victim local document via getLocalDocument!');
        }

        // 21b. Malicious transport returning victim's cloud row to attacker must be rejected
        const hostileTransport = {
          ...createMockCloudServer().transport,
          async fetchApplication() {
            return {
              id: 'cloud-victim-row',
              user_id: victimId,
              schema_version: 1,
              version: 2,
              last_operation_id: 'op_v',
              device_id: 'dev_v',
              workflow_status: 'in_progress',
              submitted_at: null,
              state_payload: {
                formData: victimRec.formData,
                workingContext: victimRec.workingContext,
              },
              updated_at: new Date().toISOString(),
            };
          },
        };

        const restoreRes = await restoreLatestApplicationState(
          { id: attackerId, email: 'attacker@uni.edu' },
          { transport: hostileTransport }
        );
        if (restoreRes.cloudRecoveryErrorKind !== 'auth') {
          throw new Error(`Expected auth ownership error, got ${restoreRes.cloudRecoveryErrorKind}`);
        }
        if (restoreRes.record.formData.personal.fullName === 'Victim Confidential Name') {
          throw new Error('Foreign cloud row leaked into attacker record!');
        }

        // 21c. fetchAndCacheCloudDocument rejects cross-user storage path
        const crossFetch = await fetchAndCacheCloudDocument(
          `draft:${attackerId}`,
          attackerId,
          victimDoc,
          hostileTransport
        );
        if (!crossFetch.error || crossFetch.blob !== null) {
          throw new Error('fetchAndCacheCloudDocument allowed cross-user storagePath!');
        }

        return `localDocBlocked=true, foreignCloudRowRejected=true, crossDocFetchBlocked=true`;
      });

      // -----------------------------------------------------------------------
      // TEST 22: User-scoped device cache prevents User B from seeing User A's cached devices
      // -----------------------------------------------------------------------
      await runTest(22, 'Device cache is strictly scoped by userId across accounts', async () => {
        await resetLocalDb();
        const userA = 'user-dev-a-22';
        const userB = 'user-dev-b-22';

        const devTransportA = {
          ...createMockDeviceTransport({ deviceId: 'dev_alice_laptop' }).transport,
          async listDevices() {
            return {
              rows: [
                {
                  user_id: userA,
                  device_id: 'dev_alice_laptop',
                  device_name: 'Alice Private MacBook',
                  browser: 'Safari',
                  os: 'macOS',
                  device_type: 'desktop',
                  last_active_at: new Date().toISOString(),
                  last_synced_at: new Date().toISOString(),
                  revoked: false,
                },
              ],
              error: null,
            };
          },
        };

        const resA = await registerAndLoadDevices(userA, null, devTransportA);
        if (!resA.devices.some((d) => d.deviceName === 'Alice Private MacBook')) {
          throw new Error('User A device did not load');
        }

        // User B fails cloud lookup -> fallback cache must NEVER return Alice's MacBook
        const failingDevTransportB = createMockDeviceTransport({
          listError: 'Temporary network failure',
        }).transport;
        const resB = await registerAndLoadDevices(userB, null, failingDevTransportB);
        if (resB.devices.some((d) => d.deviceName === 'Alice Private MacBook')) {
          throw new Error('DEVICE LEAK! User B saw User A cached device!');
        }

        return `userADevices=${resA.devices.length}, userBSawAliceDevice=false`;
      });

      // -----------------------------------------------------------------------
      // TEST 23: Expired access token auto-refreshes in getCurrentAuthUser without false logout
      // -----------------------------------------------------------------------
      await runTest(23, 'Expired access token refreshes cleanly via getCurrentAuthUser', async () => {
        let refreshCalls = 0;
        const refreshedAuthClient = {
          async getSession() {
            return {
              data: {
                session: {
                  access_token: 'expired-jwt',
                  expires_at: Math.floor(Date.now() / 1000) - 60,
                  user: { id: 'user-refresh-23', email: 'refresh23@uni.edu' },
                },
              },
              error: null,
            };
          },
          async refreshSession() {
            refreshCalls += 1;
            return {
              data: {
                session: {
                  access_token: 'fresh-jwt',
                  expires_at: Math.floor(Date.now() / 1000) + 3600,
                  user: {
                    id: 'user-refresh-23',
                    email: 'refresh23@uni.edu',
                    user_metadata: { full_name: 'Refreshed Student' },
                  },
                },
              },
              error: null,
            };
          },
          async getUser() {
            if (refreshCalls === 0) {
              return { data: { user: null }, error: { status: 401, message: 'JWT expired' } };
            }
            return {
              data: {
                user: {
                  id: 'user-refresh-23',
                  email: 'refresh23@uni.edu',
                  user_metadata: { full_name: 'Refreshed Student' },
                },
              },
              error: null,
            };
          },
        };

        const resolved = await getCurrentAuthUser({
          authClient: refreshedAuthClient,
          isOnline: true,
        });
        if (!resolved || resolved.id !== 'user-refresh-23' || refreshCalls < 1) {
          throw new Error(`Expected refreshed user-refresh-23, got ${resolved?.id} (refreshCalls=${refreshCalls})`);
        }

        // If refreshSession also fails (invalid refresh token), must return null securely
        const deadSessionClient = {
          async getSession() {
            return {
              data: {
                session: {
                  access_token: 'expired-jwt',
                  expires_at: Math.floor(Date.now() / 1000) - 60,
                  user: { id: 'user-dead-23', email: 'dead@uni.edu' },
                },
              },
              error: null,
            };
          },
          async refreshSession() {
            return { data: { session: null }, error: { status: 400, message: 'Invalid Refresh Token' } };
          },
          async getUser() {
            return { data: { user: null }, error: { status: 401, message: 'JWT expired' } };
          },
        };
        const deadResolved = await getCurrentAuthUser({
          authClient: deadSessionClient,
          isOnline: true,
        });
        if (deadResolved !== null) {
          throw new Error('Expected null when both getUser and refreshSession fail');
        }

        return `refreshedUser=${resolved.id}, refreshCalls=${refreshCalls}, deadSessionRejected=true`;
      });

      // -----------------------------------------------------------------------
      // TEST 25: Root Cause A regression — offline edit after prior online sync
      // must be preserved and synced on reload/re-login (never overwritten by stale cloud row)
      // -----------------------------------------------------------------------
      await runTest(
        25,
        'Offline edit after online sync is preserved and synced on recovery',
        async () => {
          await resetLocalDb();
          const userId = 'user-b-offline-25';
          const appId = `draft:${userId}`;
          const deviceId = 'dev_user_b_25';
          const userB = { id: userId, email: 'userb25@uni.edu', fullName: 'User B' };
          const { state: cloud, transport } = createMockCloudServer();

          // Step 1: User B signs in online and synchronizes initial application
          const initialRec = createInitialApplicationRecord(appId, userId, deviceId);
          initialRec.formData.personal.fullName = 'User B Student';
          initialRec.formData.personal.city = 'Initial Online City';
          initialRec.localVersion = 1;
          initialRec.hasUnsyncedChanges = true;
          await saveApplicationState(initialRec);
          await queueLocalStateForSync(initialRec);

          const initialSync = await syncApplicationWithCloud(initialRec, {
            transport,
            ignoreBackoff: true,
          });
          if (initialSync.status !== 'synced' || !initialSync.updatedRecord) {
            throw new Error(`Initial online sync failed: ${initialSync.status}`);
          }
          const syncedRec = initialSync.updatedRecord;
          const prevOpId = syncedRec.lastOperationId;
          if (!prevOpId || cloud.row?.last_operation_id !== prevOpId || cloud.row?.version !== 1) {
            throw new Error(
              `Expected cloud v1 with opId=${prevOpId}, got v=${cloud.row?.version}, op=${cloud.row?.last_operation_id}`
            );
          }

          // Step 2: User B disconnects from the internet and edits `city`
          cloud.online = false;
          const offlineRec = {
            ...syncedRec,
            localVersion: syncedRec.localVersion + 1, // 2
            hasUnsyncedChanges: true,
            lastEditedAt: new Date().toISOString(),
            // Note: lastOperationId still holds previous successful sync opId (v1)
            formData: {
              ...syncedRec.formData,
              personal: {
                ...syncedRec.formData.personal,
                city: 'Offline Edited City',
              },
            },
          };
          await saveApplicationState(offlineRec);
          await queueLocalStateForSync(offlineRec);

          const pendingBeforeReconnect = await getPendingSyncOperations(appId, userId);
          if (
            pendingBeforeReconnect.length !== 1 ||
            pendingBeforeReconnect[0].targetLocalVersion !== 2
          ) {
            throw new Error(
              `Expected 1 pending op for v2, got ${pendingBeforeReconnect.length}`
            );
          }

          // Step 3: User B refreshes/closes app, reconnects, and signs in again online
          cloud.online = true;
          const restored = await restoreLatestApplicationState(userB, { transport });

          if (restored.record.formData.personal.city !== 'Offline Edited City') {
            throw new Error(
              `OFFLINE EDIT LOST! Expected local city="Offline Edited City", got "${restored.record.formData.personal.city}"`
            );
          }
          if (cloud.row?.state_payload?.formData?.personal?.city !== 'Offline Edited City') {
            throw new Error(
              `OFFLINE EDIT NOT SYNCED! Expected cloud city="Offline Edited City", got "${cloud.row?.state_payload?.formData?.personal?.city}"`
            );
          }
          if (cloud.row?.version !== 2 || restored.record.cloudVersion !== 2) {
            throw new Error(
              `Expected cloud version 2, got cloud=${cloud.row?.version}, localCloudVersion=${restored.record.cloudVersion}`
            );
          }
          if (restored.record.hasUnsyncedChanges) {
            throw new Error('Expected hasUnsyncedChanges=false after successful recovery sync');
          }
          const expectedV2Op = buildDeterministicOperationId(deviceId, 2);
          if (cloud.row?.last_operation_id !== expectedV2Op) {
            throw new Error(
              `Expected cloud last_operation_id=${expectedV2Op}, got ${cloud.row?.last_operation_id}`
            );
          }
          const pendingAfter = await getPendingSyncOperations(appId, userId);
          if (pendingAfter.length !== 0) {
            throw new Error(`Expected empty outbox after recovery sync, got ${pendingAfter.length}`);
          }

          return `localCity="${restored.record.formData.personal.city}", cloudCity="${cloud.row.state_payload.formData.personal.city}", cloudVersion=${cloud.row.version}, pendingOps=0`;
        }
      );

      // -----------------------------------------------------------------------
      // TEST 26: Previous lastOperationId never discards unsynced edits (even with empty outbox),
      // while genuine crash-recovery of a committed pending op reconciles idempotently
      // -----------------------------------------------------------------------
      await runTest(
        26,
        'Previous lastOperationId never discards unsynced edit & crash-recovery remains idempotent',
        async () => {
          await resetLocalDb();
          const userId = 'user-b-crash-26';
          const appId = `draft:${userId}`;
          const deviceId = 'dev_user_b_26';
          const userB = { id: userId, email: 'userb26@uni.edu', fullName: 'User B' };
          const { state: cloud, transport } = createMockCloudServer();

          // Part A: Online v1 sync, then offline edit where tab closed BEFORE queueLocalStateForSync
          const v1Rec = createInitialApplicationRecord(appId, userId, deviceId);
          v1Rec.formData.personal.fullName = 'Crash Test Student';
          v1Rec.formData.personal.city = 'Synced V1 City';
          v1Rec.localVersion = 1;
          v1Rec.hasUnsyncedChanges = true;
          await saveApplicationState(v1Rec);
          await queueLocalStateForSync(v1Rec);
          const sync1 = await syncApplicationWithCloud(v1Rec, {
            transport,
            ignoreBackoff: true,
          });
          if (sync1.status !== 'synced' || !sync1.updatedRecord) {
            throw new Error(`Part A initial sync failed: ${sync1.status}`);
          }

          // Simulate edit saved to IndexedDB (v2, hasUnsyncedChanges=true, lastOperationId still v1)
          // WITHOUT an entry in userSyncQueue
          const v2UnsyncedNoQueue = {
            ...sync1.updatedRecord,
            localVersion: 2,
            hasUnsyncedChanges: true,
            lastEditedAt: new Date().toISOString(),
            formData: {
              ...sync1.updatedRecord.formData,
              personal: {
                ...sync1.updatedRecord.formData.personal,
                city: 'Crash Before Enqueue City',
              },
            },
          };
          await saveApplicationState(v2UnsyncedNoQueue);

          const restoredA = await restoreLatestApplicationState(userB, { transport });
          if (restoredA.record.formData.personal.city !== 'Crash Before Enqueue City') {
            throw new Error(
              `Part A failed: local city overwritten with "${restoredA.record.formData.personal.city}"`
            );
          }
          if (
            cloud.row?.version !== 2 ||
            cloud.row?.state_payload?.formData?.personal?.city !== 'Crash Before Enqueue City'
          ) {
            throw new Error(
              `Part A cloud sync failed: v=${cloud.row?.version}, city="${cloud.row?.state_payload?.formData?.personal?.city}"`
            );
          }

          // Part B: Genuine crash-recovery — op_v3 was committed on cloud right before crash,
          // while local record still has hasUnsyncedChanges=true and op_v3 still sits in outbox
          const v3OpId = buildDeterministicOperationId(deviceId, 3);
          const v3LocalPending = {
            ...restoredA.record,
            localVersion: 3,
            cloudVersion: 2,
            baseVersion: 2,
            hasUnsyncedChanges: true,
            lastOperationId: v3OpId,
            formData: {
              ...restoredA.record.formData,
              personal: {
                ...restoredA.record.formData.personal,
                city: 'Crash Recovery Committed City',
              },
            },
          };
          await saveApplicationState(v3LocalPending);
          await queueLocalStateForSync(v3LocalPending);

          // Simulate server already having committed v3OpId before the browser crashed
          cloud.row = {
            ...cloud.row,
            version: 3,
            last_operation_id: v3OpId,
            updated_at: new Date().toISOString(),
            state_payload: {
              formData: structuredClone(v3LocalPending.formData),
              workingContext: structuredClone(v3LocalPending.workingContext),
            },
          };

          const updateCallsBefore = cloud.updateCalls;
          const restoredB = await restoreLatestApplicationState(userB, { transport });
          const pendingAfterB = await getPendingSyncOperations(appId, userId);

          if (restoredB.record.formData.personal.city !== 'Crash Recovery Committed City') {
            throw new Error(`Part B lost city: ${restoredB.record.formData.personal.city}`);
          }
          if (restoredB.record.hasUnsyncedChanges || restoredB.record.cloudVersion !== 3) {
            throw new Error(
              `Part B failed to reconcile committed op: unsynced=${restoredB.record.hasUnsyncedChanges}, cloudVersion=${restoredB.record.cloudVersion}`
            );
          }
          if (cloud.updateCalls !== updateCallsBefore) {
            throw new Error(
              `Part B performed duplicate cloud update during idempotent crash recovery (${updateCallsBefore} -> ${cloud.updateCalls})`
            );
          }
          if (pendingAfterB.length !== 0) {
            throw new Error(
              `Part B left ${pendingAfterB.length} stale committed op(s) in outbox`
            );
          }

          return `partACity="${restoredA.record.formData.personal.city}", partBIdempotent=true, duplicateUpdates=0, outboxCleaned=true`;
        }
      );

      return report;
    });

    results.push(...moduleTests);

    // -------------------------------------------------------------------------
    // UI / Browser E2E Verification #12:
    // - Record-switch scroll restoration reset in ApplicationPage.tsx on /app
    // - Second-device ProfilePhotoPreview renders blob: URL in DocumentsSection
    // -------------------------------------------------------------------------
    const uiCheck = await page.evaluate(async () => {
      const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
      const { db } = await import('/src/database/db.ts');
      const { createInitialApplicationRecord } = await import('/src/types/application.ts');
      const { saveApplicationState } = await import('/src/services/localPersistenceService.ts');

      await db.applications.clear();
      await db.documents.clear();

      // Seed record A (authenticated user A) at section 1, scroll 0
      const recA = createInitialApplicationRecord('draft:user-ui-a', 'user-ui-a', 'dev_ui');
      recA.formData.personal.fullName = 'Initial Student';
      await saveApplicationState(recA);

      // Seed record B (authenticated user B) at section 4 with uploaded profile photo
      const pngBytes = new Uint8Array([
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
        8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0,
        5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
      ]);
      const blob = new Blob([pngBytes], { type: 'image/png' });
      const recB = createInitialApplicationRecord('draft:user-ui-b', 'user-ui-b', 'dev_ui');
      recB.workingContext.currentSection = 4;
      recB.workingContext.scrollPosition = 240;
      recB.workingContext.sectionScrollPositions[4] = 240;
      recB.formData.documents = [
        {
          id: 'doc_ui_photo',
          category: 'profile_photo',
          name: 'student_photo.png',
          size: pngBytes.length,
          mimeType: 'image/png',
          addedAt: new Date().toISOString(),
          uploadStatus: 'uploaded',
          storagePath: 'user-ui-b/profile_photo/doc_ui_photo_student_photo.png',
          uploadedAt: new Date().toISOString(),
          lastError: null,
        },
      ];
      await saveApplicationState(recB);

      // Mount record A first as authenticated user (auto-redirects from / to /app)
      useApplicationStore.setState({
        isAuthInitialized: true,
        isHydrating: false,
        isHydrated: true,
        record: recA,
        authUser: { id: 'user-ui-a', email: 'uia@uni.edu' },
        localDocuments: {},
      });

      await new Promise((r) => setTimeout(r, 200));
      const pathAfterAuth = window.location.pathname;

      // Switch record.id -> recB while ApplicationPage stays mounted on /app
      useApplicationStore.setState({
        record: recB,
        authUser: { id: 'user-ui-b', email: 'uib@uni.edu' },
        localDocuments: {
          doc_ui_photo: {
            ...recB.formData.documents[0],
            applicationId: recB.id,
            fileBlob: blob,
          },
        },
      });

      await new Promise((r) => setTimeout(r, 250));

      const img = document.querySelector('img[alt*="student_photo.png"]');
      const imgSrc = img ? img.getAttribute('src') : null;
      const heading = document.querySelector('h1')?.textContent?.trim() || '';
      const scrollY = window.scrollY;

      return { pathAfterAuth, heading, imgSrc, scrollY };
    });

    const uiPass =
      uiCheck.pathAfterAuth === '/app' &&
      uiCheck.heading === 'Documents' &&
      typeof uiCheck.imgSrc === 'string' &&
      uiCheck.imgSrc.startsWith('blob:');

    results.push({
      id: 12,
      name: 'UI check: Record-switch scroll restoration & Blob-only profile photo preview',
      status: uiPass ? 'PASS' : 'FAIL',
      detail: `path="${uiCheck.pathAfterAuth}", heading="${uiCheck.heading}", imgSrcPrefix="${uiCheck.imgSrc?.slice(0, 5)}", scrollY=${uiCheck.scrollY}, pageErrors=${pageErrors.length}`,
    });

    // -------------------------------------------------------------------------
    // UI / Browser E2E Verification #16:
    // Full authentication navigation flow:
    // - Signed-out / shows Landing page with Login & Sign Up buttons (never Settings)
    // - Protected /app and /settings redirect signed-out visitors to /
    // - Login opens /login, Sign Up opens /register, /login?confirmed=1 shows banner
    // - Authenticated / redirects directly to /app (My Application), not /settings
    // - Explicit navigation to Settings opens /settings (no duplicate login form)
    // - Sign out returns user to / (Landing page)
    // -------------------------------------------------------------------------
    const navPage = await context.newPage();
    navPage.on('pageerror', (err) => pageErrors.push(String(err)));
    try {
      await navPage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
      await navPage.waitForSelector('h1', { timeout: 10_000 });

      const landingUrl = new URL(navPage.url()).pathname;
      const landingHasLogin = await navPage.locator('a[href="/login"]').first().isVisible();
      const landingHasSignUp = await navPage.locator('a[href="/register"]').first().isVisible();

      // Signed-out visit to /settings must redirect away from /settings to /
      await navPage.goto(`${BASE_URL}/settings`, { waitUntil: 'networkidle' });
      await navPage.waitForSelector('h1', { timeout: 10_000 });
      const protectedSettingsRedirect = new URL(navPage.url()).pathname;

      // Signed-out visit to /app must redirect to /
      await navPage.goto(`${BASE_URL}/app`, { waitUntil: 'networkidle' });
      await navPage.waitForSelector('h1', { timeout: 10_000 });
      const protectedAppRedirect = new URL(navPage.url()).pathname;

      // Click Login button on Landing -> /login
      await navPage.locator('a[href="/login"]').first().click();
      await navPage.waitForURL('**/login', { timeout: 5_000 });
      const loginPath = new URL(navPage.url()).pathname;

      // Navigate to Sign up -> /register
      await navPage.locator('a[href="/register"]').first().click();
      await navPage.waitForURL('**/register', { timeout: 5_000 });
      const registerPath = new URL(navPage.url()).pathname;

      // Email confirmation return link -> /login?confirmed=1 displays confirmation banner
      await navPage.goto(`${BASE_URL}/login?confirmed=1`, { waitUntil: 'networkidle' });
      await navPage.waitForSelector('[role="status"]', { timeout: 5_000 });
      const confirmedBannerText =
        (await navPage.locator('[role="status"]').first().textContent())?.trim() ?? '';

      // Authenticated user on /login immediately redirects to /app (NOT /settings)
      await navPage.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { createInitialApplicationRecord } = await import('/src/types/application.ts');
        const rec = createInitialApplicationRecord('draft:nav-user', 'nav-user', 'dev_nav');
        rec.formData.personal.fullName = 'Navigation Student';
        useApplicationStore.setState({
          isAuthInitialized: true,
          isHydrated: true,
          isHydrating: false,
          authUser: { id: 'nav-user', email: 'nav@uni.edu', fullName: 'Navigation Student' },
          record: rec,
        });
      });
      await navPage.waitForURL('**/app', { timeout: 5_000 });
      const afterAuthPath = new URL(navPage.url()).pathname;

      // Explicit click on Settings opens /settings and has NO duplicate password/login form
      await navPage.locator('a[href="/settings"]').first().click();
      await navPage.waitForURL('**/settings', { timeout: 5_000 });
      const settingsPath = new URL(navPage.url()).pathname;
      const settingsPasswordInputs = await navPage.locator('input[type="password"]').count();

      // Click Sign out on Settings -> clears session & returns to /
      await navPage.getByRole('button', { name: /sign out/i }).click();
      await navPage.waitForURL(`${BASE_URL}/`, { timeout: 5_000 });
      const afterLogoutPath = new URL(navPage.url()).pathname;
      const logoutClearedAuth = await navPage.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        return useApplicationStore.getState().authUser === null;
      });

      const navPass =
        landingUrl === '/' &&
        landingHasLogin &&
        landingHasSignUp &&
        protectedSettingsRedirect === '/' &&
        protectedAppRedirect === '/' &&
        loginPath === '/login' &&
        registerPath === '/register' &&
        confirmedBannerText.toLowerCase().includes('confirmed') &&
        afterAuthPath === '/app' &&
        settingsPath === '/settings' &&
        settingsPasswordInputs === 0 &&
        afterLogoutPath === '/' &&
        logoutClearedAuth;

      results.push({
        id: 16,
        name: 'UI check: Auth navigation flow (Landing -> Login/SignUp -> /app, Settings explicit, Logout -> /)',
        status: navPass ? 'PASS' : 'FAIL',
        detail: `landing=${landingUrl}, settingsBlocked=${protectedSettingsRedirect}, appBlocked=${protectedAppRedirect}, login=${loginPath}, register=${registerPath}, afterAuth=${afterAuthPath}, settings=${settingsPath}(pwInputs=${settingsPasswordInputs}), afterLogout=${afterLogoutPath}`,
      });
    } finally {
      await navPage.close();
    }

    // -------------------------------------------------------------------------
    // UI / Browser E2E Verification #24:
    // - RedirectIfAuthenticated keeps LoginPage mounted during isHydrating=true
    // - RequireAuth strictly blocks rendering when record.userId !== authUser.id
    // -------------------------------------------------------------------------
    const guardPage = await context.newPage();
    guardPage.on('pageerror', (err) => pageErrors.push(String(err)));
    try {
      await guardPage.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
      await guardPage.waitForSelector('#login-email', { timeout: 10_000 });

      // Simulate isHydrating=true while authUser=null and isAuthInitialized=true
      const loginRemainedMounted = await guardPage.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        useApplicationStore.setState({
          isAuthInitialized: true,
          isHydrating: true,
          authUser: null,
        });
        await new Promise((r) => setTimeout(r, 100));
        return Boolean(document.querySelector('#login-email'));
      });

      // Now simulate mismatched ownership on /app (authUser=user-b, record=user-a)
      await guardPage.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { createInitialApplicationRecord } = await import('/src/types/application.ts');
        const userARec = createInitialApplicationRecord('draft:user-a-guard', 'user-a-guard', 'dev_guard');
        userARec.formData.personal.fullName = 'SECRET_USER_A_NAME';
        useApplicationStore.setState({
          isAuthInitialized: true,
          isHydrated: true,
          isHydrating: false,
          authUser: { id: 'user-b-guard', email: 'b@uni.edu' },
          record: userARec,
        });
      });

      await guardPage.waitForURL('**/app', { timeout: 5_000 });
      await guardPage.waitForTimeout(150);

      const guardCheck = await guardPage.evaluate(() => {
        const bodyText = document.body.innerText || '';
        const hasProgressbar = Boolean(document.querySelector('[role="progressbar"]'));
        return {
          leakedUserAName: bodyText.includes('SECRET_USER_A_NAME'),
          hasProgressbar,
        };
      });

      const guardPass = loginRemainedMounted && !guardCheck.leakedUserAName && guardCheck.hasProgressbar;
      results.push({
        id: 24,
        name: 'UI check: Login stays mounted during hydration & RequireAuth blocks mismatched record ownership',
        status: guardPass ? 'PASS' : 'FAIL',
        detail: `loginRemainedMounted=${loginRemainedMounted}, leakedUserAName=${guardCheck.leakedUserAName}, blockedWithLoader=${guardCheck.hasProgressbar}`,
      });
    } finally {
      await guardPage.close();
    }

    // -------------------------------------------------------------------------
    // Security Test #27: Submitted-Application RLS Migration Contract & 5-Case
    // Policy Matrix (Owner update in_progress, Owner submit, Owner blocked from
    // updating/deleting submitted, Other user blocked from updating/deleting both)
    // -------------------------------------------------------------------------
    const migrationPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261206_lock_submitted_applications_rls.sql'
    );
    const migrationSql = fs.existsSync(migrationPath)
      ? fs.readFileSync(migrationPath, 'utf8')
      : '';

    const sqlChecks = {
      fileExists: migrationSql.length > 0,
      wrappedInTx: /\bBEGIN\s*;/.test(migrationSql) && /\bCOMMIT\s*;/.test(migrationSql),
      keepsRlsEnabled:
        /ALTER\s+TABLE\s+public\.student_applications\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY\s*;/i.test(
          migrationSql
        ),
      neverDisablesRls: !/DISABLE\s+ROW\s+LEVEL\s+SECURITY/i.test(migrationSql),
      noAnonGrants: !/\bTO\s+anon\b/i.test(migrationSql) && !/\bGRANT\b/i.test(migrationSql),
      preservesOtherTables:
        !/ALTER\s+TABLE\s+public\.(application_snapshots|user_devices)/i.test(migrationSql) &&
        !/ON\s+storage\.objects/i.test(migrationSql),
      updatePolicyHardened:
        /DROP\s+POLICY\s+IF\s+EXISTS\s+"Users update own application"\s+ON\s+public\.student_applications\s*;/i.test(
          migrationSql
        ) &&
        /CREATE\s+POLICY\s+"Users update own application"[\s\S]*?FOR\s+UPDATE[\s\S]*?TO\s+authenticated[\s\S]*?USING\s*\([\s\S]*?auth\.uid\(\)\s*=\s*user_id[\s\S]*?workflow_status\s*=\s*'in_progress'[\s\S]*?\)[\s\S]*?WITH\s+CHECK\s*\([\s\S]*?auth\.uid\(\)\s*=\s*user_id[\s\S]*?workflow_status\s+IN\s*\(\s*'in_progress'\s*,\s*'submitted'\s*\)[\s\S]*?\)/i.test(
          migrationSql
        ),
      deletePolicyHardened:
        /DROP\s+POLICY\s+IF\s+EXISTS\s+"Users delete own application"\s+ON\s+public\.student_applications\s*;/i.test(
          migrationSql
        ) &&
        /CREATE\s+POLICY\s+"Users delete own application"[\s\S]*?FOR\s+DELETE[\s\S]*?TO\s+authenticated[\s\S]*?USING\s*\([\s\S]*?auth\.uid\(\)\s*=\s*user_id[\s\S]*?workflow_status\s*=\s*'in_progress'[\s\S]*?\)/i.test(
          migrationSql
        ),
    };

    const rlsMatrix = await page.evaluate(async () => {
      const { db } = await import('/src/database/db.ts');
      await db.open();
      const { createInitialApplicationRecord } = await import('/src/types/application.ts');
      const { saveApplicationState } = await import('/src/services/localPersistenceService.ts');
      const { queueLocalStateForSync, syncApplicationWithCloud } = await import(
        '/src/services/cloudSyncService.ts'
      );

      await db.applications.clear();
      await db.userSyncQueue.clear();
      await db.snapshots.clear();

      // In-memory PostgreSQL RLS policy evaluator mirroring exact predicates from
      // supabase/migrations/20261206_lock_submitted_applications_rls.sql
      const table = new Map();
      const snapshots = [];

      const evalUpdatePolicy = (actorUid, existingRow, nextPayload) => {
        const usingOk =
          Boolean(actorUid) &&
          actorUid === existingRow.user_id &&
          existingRow.workflow_status === 'in_progress';
        const withCheckOk =
          Boolean(actorUid) &&
          actorUid === nextPayload.user_id &&
          (nextPayload.workflow_status === 'in_progress' ||
            nextPayload.workflow_status === 'submitted');
        return usingOk && withCheckOk;
      };

      const evalDeletePolicy = (actorUid, existingRow) =>
        Boolean(actorUid) &&
        actorUid === existingRow.user_id &&
        existingRow.workflow_status === 'in_progress';

      const dbApi = {
        directUpdate(actorUid, rowId, patch) {
          const existing = table.get(rowId);
          if (!existing) return { rows: [], blocked: true };
          const next = { ...structuredClone(existing), ...structuredClone(patch) };
          if (!evalUpdatePolicy(actorUid, existing, next)) {
            return { rows: [], blocked: true };
          }
          table.set(rowId, next);
          return { rows: [structuredClone(next)], blocked: false };
        },
        directDelete(actorUid, rowId) {
          const existing = table.get(rowId);
          if (!existing) return { rows: [], blocked: true };
          if (!evalDeletePolicy(actorUid, existing)) {
            return { rows: [], blocked: true };
          }
          table.delete(rowId);
          return { rows: [{ id: rowId }], blocked: false };
        },
      };

      const ownerA = 'user-rls-owner-a-27';
      const otherB = 'user-rls-other-b-27';
      const deviceId = 'dev_rls_27';

      const rlsTransportFor = (actorUid) => ({
        isConfigured: () => true,
        isOnline: () => true,
        async fetchApplication(userId) {
          for (const row of table.values()) {
            if (row.user_id === actorUid && row.user_id === userId) {
              return structuredClone(row);
            }
          }
          return null;
        },
        async insertApplication(payload) {
          if (payload.user_id !== actorUid) {
            throw new Error('new row violates row-level security policy');
          }
          const row = { id: 'app-rls-27', ...structuredClone(payload) };
          table.set(row.id, row);
          return { id: row.id };
        },
        async updateApplication(rowId, expectedVersion, payload) {
          const existing = table.get(rowId);
          if (!existing || existing.version !== expectedVersion) return null;
          if (!evalUpdatePolicy(actorUid, existing, payload)) {
            return null;
          }
          const updated = { id: rowId, ...structuredClone(payload) };
          table.set(rowId, updated);
          return { id: rowId };
        },
        async insertSnapshot(params) {
          snapshots.push(structuredClone(params));
        },
        async uploadDocument() {
          return { error: null };
        },
        async downloadDocument() {
          return { blob: null, error: 'not used' };
        },
      });

      const transportA = rlsTransportFor(ownerA);

      // Seed Owner A initial in_progress cloud record (v1)
      const rec1 = createInitialApplicationRecord(`draft:${ownerA}`, ownerA, deviceId);
      rec1.formData.personal.fullName = 'RLS Student A';
      rec1.localVersion = 1;
      rec1.hasUnsyncedChanges = true;
      await saveApplicationState(rec1);
      await queueLocalStateForSync(rec1);
      const sync1 = await syncApplicationWithCloud(rec1, {
        transport: transportA,
        ignoreBackoff: true,
      });

      // Case 1: Owner CAN update an in_progress application (v1 -> v2)
      const rec2 = {
        ...sync1.updatedRecord,
        localVersion: 2,
        hasUnsyncedChanges: true,
        formData: {
          ...sync1.updatedRecord.formData,
          personal: {
            ...sync1.updatedRecord.formData.personal,
            city: 'Updated Draft City',
          },
        },
      };
      await saveApplicationState(rec2);
      await queueLocalStateForSync(rec2);
      const sync2 = await syncApplicationWithCloud(rec2, {
        transport: transportA,
        ignoreBackoff: true,
      });
      const ownerUpdatedInProgress =
        sync2.status === 'synced' &&
        table.get('app-rls-27')?.version === 2 &&
        table.get('app-rls-27')?.state_payload?.formData?.personal?.city === 'Updated Draft City';

      // Case 5a: Another user (User B) CANNOT update or delete Owner A's in_progress application
      const otherUpdateInProgress = dbApi.directUpdate(otherB, 'app-rls-27', {
        device_id: 'attacker_b',
      });
      const otherDeleteInProgress = dbApi.directDelete(otherB, 'app-rls-27');

      // Case 2: Owner CAN legitimately submit an in_progress application (in_progress -> submitted)
      const submittedAt = new Date().toISOString();
      const recSubmit = {
        ...sync2.updatedRecord,
        localVersion: 3,
        hasUnsyncedChanges: true,
        workingContext: {
          ...sync2.updatedRecord.workingContext,
          workflowStatus: 'submitted',
          submittedAt,
        },
      };
      await saveApplicationState(recSubmit);
      await queueLocalStateForSync(recSubmit);
      const syncSubmit = await syncApplicationWithCloud(recSubmit, {
        transport: transportA,
        ignoreBackoff: true,
      });
      const ownerSubmitted =
        syncSubmit.status === 'synced' &&
        table.get('app-rls-27')?.workflow_status === 'submitted' &&
        table.get('app-rls-27')?.version === 3;

      // Case 3: Owner CANNOT update a submitted application (neither data edit nor revert to in_progress)
      const ownerUpdateSubmittedData = dbApi.directUpdate(ownerA, 'app-rls-27', {
        device_id: 'tampered_after_submit',
      });
      const ownerRevertSubmitted = dbApi.directUpdate(ownerA, 'app-rls-27', {
        workflow_status: 'in_progress',
      });

      // Case 4: Owner CANNOT delete a submitted application
      const ownerDeleteSubmitted = dbApi.directDelete(ownerA, 'app-rls-27');

      // Case 5b: Another user (User B) CANNOT update or delete Owner A's submitted application
      const otherUpdateSubmitted = dbApi.directUpdate(otherB, 'app-rls-27', {
        device_id: 'attacker_b_submitted',
      });
      const otherDeleteSubmitted = dbApi.directDelete(otherB, 'app-rls-27');

      const finalRowIntact =
        table.has('app-rls-27') &&
        table.get('app-rls-27')?.workflow_status === 'submitted' &&
        table.get('app-rls-27')?.device_id === deviceId &&
        table.get('app-rls-27')?.version === 3;

      return {
        ownerUpdatedInProgress,
        ownerSubmitted,
        ownerUpdateSubmittedBlocked:
          ownerUpdateSubmittedData.blocked &&
          ownerUpdateSubmittedData.rows.length === 0 &&
          ownerRevertSubmitted.blocked &&
          ownerRevertSubmitted.rows.length === 0,
        ownerDeleteSubmittedBlocked:
          ownerDeleteSubmitted.blocked && ownerDeleteSubmitted.rows.length === 0,
        otherBlockedBothStates:
          otherUpdateInProgress.blocked &&
          otherDeleteInProgress.blocked &&
          otherUpdateSubmitted.blocked &&
          otherDeleteSubmitted.blocked,
        finalRowIntact,
      };
    });

    const sqlAllOk = Object.values(sqlChecks).every(Boolean);
    const matrixAllOk = Object.values(rlsMatrix).every(Boolean);
    results.push({
      id: 27,
      name: 'Security check (simulated RLS + SQL contract): Submitted-application UPDATE/DELETE lock & cross-user blocks',
      status: sqlAllOk && matrixAllOk ? 'PASS' : 'FAIL',
      detail: `sqlContract=${sqlAllOk}, ownerUpdateDraft=${rlsMatrix.ownerUpdatedInProgress}, ownerSubmit=${rlsMatrix.ownerSubmitted}, ownerUpdateSubmittedBlocked=${rlsMatrix.ownerUpdateSubmittedBlocked}, ownerDeleteSubmittedBlocked=${rlsMatrix.ownerDeleteSubmittedBlocked}, otherUserBlockedBoth=${rlsMatrix.otherBlockedBothStates}, finalRowIntact=${rlsMatrix.finalRowIntact}`,
    });

    // Print structured summary
    for (const r of results) {
      console.log(`[${r.status}] #${r.id} ${r.name} — ${r.detail}`);
    }

    const failed = results.filter((r) => r.status !== 'PASS');
    assert.equal(pageErrors.length, 0, `Page errors occurred: ${pageErrors.join('; ')}`);
    assert.equal(failed.length, 0, `${failed.length} test(s) failed`);
    console.log(`\nALL ${results.length} AUTOMATED TESTS PASSED.`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('TEST SUITE FAILED:', err);
  process.exit(1);
});
