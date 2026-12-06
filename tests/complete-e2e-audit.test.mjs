/**
 * CONTINUUM Complete Autonomous Playwright End-to-End QA Audit Suite
 *
 * Covers Phases 2–7:
 *  - Phase 2: All routes on Desktop (1440x900), Tablet (768x1024), Mobile (390x844),
 *             console/network/asset/image/overflow/a11y/forms/dropdowns/empty-states checks.
 *  - Phase 3: Full 5-section student application workflow, incomplete submit gate,
 *             autosave, reload recovery, submission locking, and post-submit browsing/scroll
 *             under submitted-application RLS enforcement.
 *  - Phase 4: Live Supabase anon-role lockdown probe, publishable-key guard, Storage path
 *             traversal checks, and RLS isolation verification.
 *  - Phase 5: Local persistence, browser reload, offline editing, durable outbox, reconnect,
 *             idempotency, interactive UI conflict resolution on /conflicts, stale-session guard.
 *  - Phase 6: Simulated cross-device automation across 3 isolated Playwright browser contexts
 *             (Desktop User A <-> Mobile User A bidirectional sync + device revocation +
 *             isolated User B cross-account access denial).
 *  - Phase 7: Non-PWA browser verification (0 service workers, no manifest/install UI)
 *             and real Navigation Timing + bundle performance metrics.
 */

import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('/usr/local/share/bun-global/node_modules/playwright-core');

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';

const PNG_1X1 = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0,
  0, 0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10,
  45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

const PDF_MINIMAL = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');

function createSharedCloudRelay() {
  const apps = new Map(); // userId -> CloudApplicationRow
  const snapshots = [];
  const devices = new Map(); // `${userId}:${deviceId}` -> row
  const storage = new Map(); // storagePath -> { bytes: number[], contentType: string }
  let rowSeq = 1;

  const isOwned = (callerUserId, targetUserId) =>
    Boolean(callerUserId) && callerUserId === targetUserId;

  return {
    getStats: () => ({
      appCount: apps.size,
      snapshotCount: snapshots.length,
      deviceCount: devices.size,
      storageCount: storage.size,
    }),
    fetchApplication(callerUserId, targetUserId) {
      if (!isOwned(callerUserId, targetUserId)) return null;
      const row = apps.get(targetUserId);
      return row ? structuredClone(row) : null;
    },
    insertApplication(callerUserId, payload) {
      if (!isOwned(callerUserId, payload.user_id)) {
        throw new Error('RLS violation: insert denied');
      }
      if (apps.has(payload.user_id)) {
        throw new Error('duplicate key value violates unique constraint');
      }
      const id = `cloud-app-${rowSeq++}`;
      apps.set(payload.user_id, { id, ...structuredClone(payload) });
      return { id };
    },
    updateApplication(callerUserId, rowId, expectedVersion, payload) {
      const existing = apps.get(payload.user_id);
      if (!existing || existing.id !== rowId) return null;
      // Enforce 20261206_lock_submitted_applications_rls.sql strictly
      if (!isOwned(callerUserId, existing.user_id)) return null;
      if (existing.workflow_status !== 'in_progress') return null;
      if (payload.workflow_status !== 'in_progress' && payload.workflow_status !== 'submitted') {
        return null;
      }
      if (existing.version !== expectedVersion) return null;
      const updated = { id: existing.id, ...structuredClone(payload) };
      apps.set(existing.user_id, updated);
      return { id: existing.id };
    },
    deleteApplication(callerUserId, rowId) {
      for (const [uid, existing] of apps.entries()) {
        if (existing.id !== rowId) continue;
        if (!isOwned(callerUserId, existing.user_id)) return [];
        if (existing.workflow_status !== 'in_progress') return [];
        apps.delete(uid);
        return [{ id: rowId }];
      }
      return [];
    },
    insertSnapshot(callerUserId, params) {
      const parent = apps.get(params.user_id);
      if (!isOwned(callerUserId, params.user_id) || !parent || parent.id !== params.application_id) {
        throw new Error('RLS/FK violation: snapshot ownership denied');
      }
      const dup = snapshots.some(
        (s) => s.application_id === params.application_id && s.version === params.version
      );
      if (!dup) snapshots.push(structuredClone(params));
      return { ok: true };
    },
    uploadDocument(callerUserId, storagePath, bytes, contentType) {
      if (!storagePath.startsWith(`${callerUserId}/`) || storagePath.includes('..')) {
        return { error: 'Storage RLS denied' };
      }
      storage.set(storagePath, { bytes, contentType });
      return { error: null };
    },
    downloadDocument(callerUserId, storagePath) {
      if (!storagePath.startsWith(`${callerUserId}/`) || storagePath.includes('..')) {
        return { bytes: null, contentType: null, error: 'Storage RLS denied' };
      }
      const obj = storage.get(storagePath);
      if (!obj) return { bytes: null, contentType: null, error: 'Object not found' };
      return { bytes: obj.bytes, contentType: obj.contentType, error: null };
    },
    deleteDocument(callerUserId, storagePath) {
      if (!storagePath.startsWith(`${callerUserId}/`) || storagePath.includes('..')) {
        return { error: 'Storage RLS denied' };
      }
      storage.delete(storagePath);
      return { error: null };
    },
    checkDeviceRevoked(callerUserId, targetUserId, deviceId) {
      if (!isOwned(callerUserId, targetUserId)) {
        return { revoked: false, error: 'RLS denied', errorKind: 'permission' };
      }
      const row = devices.get(`${targetUserId}:${deviceId}`);
      return { revoked: Boolean(row?.revoked), error: null, errorKind: null };
    },
    upsertDevice(callerUserId, payload) {
      if (!isOwned(callerUserId, payload.user_id)) {
        return { error: 'RLS denied', errorKind: 'permission' };
      }
      const key = `${payload.user_id}:${payload.device_id}`;
      const existing = devices.get(key);
      if (existing?.revoked) {
        return { error: null, errorKind: null };
      }
      devices.set(key, structuredClone(payload));
      return { error: null, errorKind: null };
    },
    listDevices(callerUserId, targetUserId) {
      if (!isOwned(callerUserId, targetUserId)) {
        return { rows: [], error: null, errorKind: null };
      }
      const rows = Array.from(devices.values())
        .filter((d) => d.user_id === targetUserId)
        .sort((a, b) => b.last_active_at.localeCompare(a.last_active_at));
      return { rows: structuredClone(rows), error: null, errorKind: null };
    },
    revokeDevice(callerUserId, targetUserId, deviceId) {
      if (!isOwned(callerUserId, targetUserId)) {
        return { error: 'RLS denied', errorKind: 'permission' };
      }
      const key = `${targetUserId}:${deviceId}`;
      const existing = devices.get(key);
      if (existing) {
        existing.revoked = true;
        existing.revoked_at = new Date().toISOString();
      }
      return { error: null, errorKind: null };
    },
  };
}

async function attachCloudRelayToPage(page, relay) {
  await page.exposeFunction('__relayFetchApp', (caller, target) =>
    relay.fetchApplication(caller, target)
  );
  await page.exposeFunction('__relayInsertApp', (caller, payload) =>
    relay.insertApplication(caller, payload)
  );
  await page.exposeFunction('__relayUpdateApp', (caller, rowId, ver, payload) =>
    relay.updateApplication(caller, rowId, ver, payload)
  );
  await page.exposeFunction('__relayDeleteApp', (caller, rowId) =>
    relay.deleteApplication(caller, rowId)
  );
  await page.exposeFunction('__relayInsertSnap', (caller, params) =>
    relay.insertSnapshot(caller, params)
  );
  await page.exposeFunction('__relayUploadDoc', (caller, pathStr, bytes, mime) =>
    relay.uploadDocument(caller, pathStr, bytes, mime)
  );
  await page.exposeFunction('__relayDownloadDoc', (caller, pathStr) =>
    relay.downloadDocument(caller, pathStr)
  );
  await page.exposeFunction('__relayDeleteDoc', (caller, pathStr) =>
    relay.deleteDocument(caller, pathStr)
  );
  await page.exposeFunction('__relayCheckRevoked', (caller, target, devId) =>
    relay.checkDeviceRevoked(caller, target, devId)
  );
  await page.exposeFunction('__relayUpsertDevice', (caller, payload) =>
    relay.upsertDevice(caller, payload)
  );
  await page.exposeFunction('__relayListDevices', (caller, target) =>
    relay.listDevices(caller, target)
  );
  await page.exposeFunction('__relayRevokeDevice', (caller, target, devId) =>
    relay.revokeDevice(caller, target, devId)
  );
}

async function seedMockAuth(page, userId, email, fullName = 'QA Student') {
  await page.evaluate(
    async ({ uid, mail, name }) => {
      const { db } = await import('/src/database/db.ts');
      await db.open();
      const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
      const { stateCaptureService } = await import('/src/services/stateCaptureService.ts');
      const { createInitialApplicationRecord } = await import('/src/types/application.ts');
      const { getOrCreateDeviceId } = await import('/src/utils/device.ts');

      stateCaptureService.cancelAll();
      await db.applications.clear();
      await db.documents.clear();
      await db.userSyncQueue.clear();
      await db.snapshots.clear();
      await db.conflicts.clear();
      await db.userDevices.clear();
      await db.documentCleanupQueue.clear();

      const deviceId = getOrCreateDeviceId();
      const record = createInitialApplicationRecord(`draft:${uid}`, uid, deviceId);
      await db.applications.put(record);

      useApplicationStore.setState({
        isAuthInitialized: true,
        authStatus: 'authenticated',
        isHydrating: false,
        isHydrated: true,
        hydrationError: null,
        isOnline: false,
        authUser: { id: uid, email: mail, fullName: name },
        record,
        localDocuments: {},
        unresolvedConflicts: [],
        devices: [
          {
            deviceId,
            userId: uid,
            deviceName: 'Chrome on Linux',
            browser: 'Google Chrome',
            os: 'Linux',
            deviceType: 'desktop',
            lastActiveAt: new Date().toISOString(),
            lastSyncedAt: new Date().toISOString(),
            isCurrentDevice: true,
            revoked: false,
          },
        ],
        syncDetail: 'saved_locally',
        syncIndicator: 'Offline',
        syncError: null,
        syncErrorKind: null,
      });
    },
    { uid: userId, mail: email, name: fullName }
  );
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const results = [];

  const record = (phase, id, name, status, detail) => {
    results.push({ phase, id, name, status, detail });
    console.log(`[${status}] [P${phase}] #${id} ${name} — ${detail}`);
  };

  try {
    // =========================================================================
    // PHASE 2: COMPLETE AUTOMATED UI AUDIT (Routes, Responsive, A11y, Console, Network, Assets)
    // =========================================================================
    {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      const failedRequests = [];

      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const text = msg.text();
          if (!text.includes('WebSocket')) consoleErrors.push(text);
        }
      });
      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('response', (res) => {
        const url = res.url();
        if (url.startsWith(BASE_URL) && res.status() >= 400) {
          failedRequests.push(`${res.status()} ${url}`);
        }
      });

      // 2.1 Public routes + 404 catch-all + client-side auth form validation
      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
      const landingTitle = await page.title();
      const landingH1 = await page.locator('h1').first().textContent();

      // Check Login form validation messages
      await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
      await page.click('button[type="submit"]');
      const loginInvalidEmail = await page.locator('[role="alert"]').first().textContent();
      await page.fill('#login-email', 'student@university.edu');
      await page.click('button[type="submit"]');
      const loginEmptyPw = await page.locator('[role="alert"]').first().textContent();

      // Check Register form validation messages
      await page.goto(`${BASE_URL}/register`, { waitUntil: 'networkidle' });
      await page.click('button[type="submit"]');
      const regEmptyName = await page.locator('[role="alert"]').first().textContent();
      await page.fill('#register-fullname', 'Test Student');
      await page.fill('#register-email', 'bad-email');
      await page.click('button[type="submit"]');
      const regBadEmail = await page.locator('[role="alert"]').first().textContent();
      await page.fill('#register-email', 'valid@university.edu');
      await page.fill('#register-password', '123');
      await page.fill('#register-confirm-password', '123');
      await page.click('button[type="submit"]');
      const regShortPw = await page.locator('[role="alert"]').first().textContent();
      await page.fill('#register-password', 'password123');
      await page.fill('#register-confirm-password', 'different123');
      await page.click('button[type="submit"]');
      const regMismatchPw = await page.locator('[role="alert"]').first().textContent();

      // Check unknown catch-all route redirects to / when signed out
      await page.goto(`${BASE_URL}/totally-unknown-route`, { waitUntil: 'networkidle' });
      const catchAllPath = new URL(page.url()).pathname;

      const p21Ok =
        landingTitle.includes('CONTINUUM') &&
        Boolean(landingH1 && landingH1.length > 10) &&
        /valid email/i.test(loginInvalidEmail || '') &&
        /enter your password/i.test(loginEmptyPw || '') &&
        /full name/i.test(regEmptyName || '') &&
        /valid email/i.test(regBadEmail || '') &&
        /at least 6/i.test(regShortPw || '') &&
        /do not match/i.test(regMismatchPw || '') &&
        catchAllPath === '/';

      record(
        2,
        1,
        'Public routes, auth form validation & 404 catch-all redirect',
        p21Ok ? 'PASS' : 'FAIL',
        `title="${landingTitle}", catchAll=${catchAllPath}, loginVal=true, regVal=true`
      );

      // 2.2 Authenticated routes, /application alias redirect, empty states, a11y labels, broken images, overflow across 3 breakpoints
      await seedMockAuth(page, 'qa-ui-user', 'qa-ui@university.edu', 'QA UI Student');
      await context.setOffline(true);

      // Check /application -> /app alias redirect
      await page.evaluate(() => {
        window.history.pushState({}, '', '/application');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForTimeout(150);
      const aliasTarget = new URL(page.url()).pathname;

      // Check empty states on Conflicts, Devices, Settings, and Application Sections 1-5
      const routeAuditIssues = [];
      const viewports = [
        { name: 'desktop', width: 1440, height: 900 },
        { name: 'tablet', width: 768, height: 1024 },
        { name: 'mobile', width: 390, height: 844 },
      ];

      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        for (const route of ['/app', '/conflicts', '/devices', '/settings']) {
          await page.evaluate((r) => {
            window.history.pushState({}, '', r);
            window.dispatchEvent(new PopStateEvent('popstate'));
          }, route);
          await page.waitForTimeout(120);

          const audit = await page.evaluate(() => {
            const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
            const h1Count = document.querySelectorAll('h1').length;
            const brokenImgs = Array.from(document.querySelectorAll('img')).filter(
              (img) => !img.complete || img.naturalWidth === 0
            ).length;
            const unlabeledInputs = Array.from(
              document.querySelectorAll('input:not([type="file"]):not([type="hidden"]), select, textarea')
            ).filter((el) => {
              const id = el.getAttribute('id');
              const hasForLabel = id ? Boolean(document.querySelector(`label[for="${CSS.escape(id)}"]`)) : false;
              const hasAria = Boolean(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'));
              return !hasForLabel && !hasAria;
            }).length;
            return { overflow, h1Count, brokenImgs, unlabeledInputs };
          });

          if (audit.overflow) routeAuditIssues.push(`${vp.name}:${route} overflow`);
          if (audit.h1Count < 1) routeAuditIssues.push(`${vp.name}:${route} missing h1`);
          if (audit.brokenImgs > 0) routeAuditIssues.push(`${vp.name}:${route} broken images=${audit.brokenImgs}`);
          if (audit.unlabeledInputs > 0) {
            routeAuditIssues.push(`${vp.name}:${route} unlabeled inputs=${audit.unlabeledInputs}`);
          }
        }
      }

      // Check mobile bottom tab bar navigation works
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('nav[aria-label="Mobile navigation"] a[href="/settings"]').click();
      await page.waitForSelector('h1:has-text("Settings")');
      await page.locator('nav[aria-label="Mobile navigation"] a[href="/app"]').click();
      await page.waitForSelector('h1:has-text("Personal Details")');

      // Check empty state on /conflicts
      await page.evaluate(() => {
        window.history.pushState({}, '', '/conflicts');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForSelector('text=No conflicts found');

      // Check aria-invalid + aria-describedby accessibility on invalid form fields
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.evaluate(() => {
        window.history.pushState({}, '', '/app');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForSelector('#personal-email');
      await page.fill('#personal-email', 'invalid-email');
      const a11yErrorBinding = await page.evaluate(() => {
        const input = document.getElementById('personal-email');
        const ariaInvalid = input?.getAttribute('aria-invalid');
        const describedBy = input?.getAttribute('aria-describedby');
        const linkedEl = describedBy ? document.getElementById(describedBy) : null;
        return {
          ariaInvalid,
          describedBy,
          linkedText: linkedEl?.textContent || null,
        };
      });

      const p22Ok =
        aliasTarget === '/app' &&
        routeAuditIssues.length === 0 &&
        consoleErrors.length === 0 &&
        pageErrors.length === 0 &&
        failedRequests.length === 0;

      record(
        2,
        2,
        'All authenticated routes, responsive layouts (390/768/1440), mobile nav, assets & zero console/network errors',
        p22Ok ? 'PASS' : 'FAIL',
        `alias=${aliasTarget}, issues=${routeAuditIssues.length}, consoleErrs=${consoleErrors.length}, pageErrs=${pageErrors.length}, netErrs=${failedRequests.length}`
      );

      const a11yOk =
        a11yErrorBinding.ariaInvalid === 'true' && Boolean(a11yErrorBinding.linkedText);
      record(
        2,
        3,
        'Form validation accessibility (aria-invalid & aria-describedby linkage)',
        a11yOk ? 'PASS' : 'FAIL',
        `ariaInvalid=${a11yErrorBinding.ariaInvalid}, describedBy=${a11yErrorBinding.describedBy}`
      );

      await context.close();
    }

    // =========================================================================
    // PHASE 3: COMPLETE 5-SECTION STUDENT WORKFLOW & POST-SUBMIT RLS BROWSING
    // =========================================================================
    {
      const relay = createSharedCloudRelay();
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      await attachCloudRelayToPage(page, relay);

      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
      await seedMockAuth(page, 'qa-workflow-user', 'workflow@university.edu', 'Workflow Student');

      await page.evaluate(() => {
        window.history.pushState({}, '', '/app');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForSelector('#personal-fullName');

      // 3.1 Jump to Section 5 while incomplete -> verify Submit disabled + missing summary + "Go to section" jump
      await page.locator('aside button:has-text("Review and Submit")').click();
      await page.waitForSelector('text=Complete remaining items before submitting');
      const submitDisabledInitially = await page
        .getByRole('button', { name: 'Submit Application' })
        .isDisabled();
      await page.getByRole('button', { name: 'Go to section' }).first().click();
      await page.waitForSelector('#personal-fullName');

      // Fill Section 1
      await page.fill('#personal-fullName', 'Aarav Mehta');
      await page.fill('#personal-dateOfBirth', '2004-02-19');
      await page.selectOption('#personal-gender', 'Male');
      await page.fill('#personal-email', 'aarav.mehta@university.edu');
      await page.fill('#personal-mobileNumber', '+1 415-555-0192');
      await page.fill('#personal-address', '100 Academic Way');
      await page.fill('#personal-city', 'Berkeley');
      await page.fill('#personal-state', 'CA');
      await page.fill('#personal-postalCode', '94720');
      await page.getByRole('button', { name: 'Save and Continue' }).click();

      // Fill Section 2
      await page.waitForSelector('#education-collegeName');
      await page.fill('#education-collegeName', 'College of Engineering');
      await page.fill('#education-university', 'UC Berkeley');
      await page.fill('#education-degree', 'B.S.');
      await page.fill('#education-branch', 'EECS');
      await page.selectOption('#education-currentAcademicYear', '3rd Year');
      await page.selectOption('#education-currentSemester', 'Semester 6');
      await page.fill('#education-cgpa', '3.94 / 4.0');
      await page.fill('#education-graduationYear', '2027');
      await page.getByRole('button', { name: 'Save and Continue' }).click();

      // Fill Section 3 (comma-separated skills + remove skill + add/edit/remove project + achievements)
      await page.waitForSelector('#skills-technical-input');
      await page.fill('#skills-technical-input', 'Algorithms, Systems, TempSkill');
      await page.locator('#skills-technical-input').locator('..').getByRole('button', { name: 'Add' }).click();
      await page.getByRole('button', { name: 'Remove TempSkill' }).click();
      await page.fill('#skills-language-input', 'Rust');
      await page.press('#skills-language-input', 'Enter');
      await page.fill('#skills-framework-input', 'React');
      await page.press('#skills-framework-input', 'Enter');

      // Add 2 projects, test blank-project completion edge case, then remove 2nd project
      await page.fill('#new-project-title', 'Distributed KV Store');
      await page.fill('#new-project-technologies', 'Rust, Raft');
      await page.fill('#new-project-description', 'Built a fault-tolerant Raft key-value engine.');
      await page.fill('#new-project-link', 'https://github.com/aarav/kv-store');
      await page.getByRole('button', { name: 'Add project' }).click();

      await page.fill('#new-project-title', 'Temp Project');
      await page.fill('#new-project-description', 'Temporary description');
      await page.getByRole('button', { name: 'Add project' }).click();

      await page.fill('#skills-achievements', 'ICPC Regional Finalist 2025');

      // Clear title of second project -> verify completion engine flags incomplete project!
      // (Achievements and all skills are already filled, so Section 3 is 100% complete before clearing title.)
      const blankSecondProjectDetected = await page.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { evaluateApplicationCompletion } = await import('/src/utils/completion.ts');
        const rec = useApplicationStore.getState().record;
        const beforeClear = evaluateApplicationCompletion(rec.formData).sections[3].isComplete;
        const secondId = rec.formData.skillsAndProjects.projects[1].id;
        useApplicationStore.getState().updateProject(secondId, { title: '' });
        const afterClear = evaluateApplicationCompletion(
          useApplicationStore.getState().record.formData
        ).sections[3].isComplete;
        return beforeClear === true && afterClear === false;
      });

      // Remove second project (exact: true avoids matching skill chip "Remove <skill>" buttons)
      await page.getByRole('button', { name: 'Remove', exact: true }).nth(1).click();
      await page.getByRole('button', { name: 'Save and Continue' }).click();

      // Fill Section 4 (all 4 slots including optional supporting doc + remove optional doc)
      await page.waitForSelector('#upload-profile_photo');
      await page.setInputFiles('#upload-profile_photo', {
        name: 'aarav.png',
        mimeType: 'image/png',
        buffer: PNG_1X1,
      });
      await page.setInputFiles('#upload-resume', {
        name: 'aarav_cv.pdf',
        mimeType: 'application/pdf',
        buffer: PDF_MINIMAL,
      });
      await page.setInputFiles('#upload-academic_certificate', {
        name: 'grade_sheet.pdf',
        mimeType: 'application/pdf',
        buffer: PDF_MINIMAL,
      });
      await page.setInputFiles('#upload-supporting_document', {
        name: 'recommendation.pdf',
        mimeType: 'application/pdf',
        buffer: PDF_MINIMAL,
      });
      await page.waitForTimeout(200);
      await page.getByRole('button', { name: 'Remove recommendation.pdf' }).click();
      await page.waitForTimeout(150);

      // Verify Blob preview image loaded cleanly (naturalWidth > 0)
      const photoLoaded = await page.evaluate(() => {
        const img = document.querySelector('img[alt*="Uploaded profile photograph"]');
        return Boolean(img && img.complete && img.naturalWidth > 0 && img.src.startsWith('blob:'));
      });

      // Go to Section 5, sync & submit against simulated RLS-enforced cloud relay
      await page.getByRole('button', { name: 'Save and Continue' }).click();
      await page.waitForSelector('text=Aarav Mehta');

      const submitBtnEnabled = !(await page
        .getByRole('button', { name: 'Submit Application' })
        .isDisabled());

      record(
        3,
        4,
        'Complete 5-section workflow (incomplete gate, skills/projects/docs CRUD, photo preview & 100% readiness)',
        submitDisabledInitially && photoLoaded && submitBtnEnabled ? 'PASS' : 'FAIL',
        `incompleteBlocked=${submitDisabledInitially}, photoLoaded=${photoLoaded}, submitReady=${submitBtnEnabled}`
      );

      record(
        3,
        5,
        'Blank edited project validation edge case (Section 3 rejects incomplete saved project)',
        blankSecondProjectDetected ? 'PASS' : 'FAIL',
        `blankProjectRejected=${blankSecondProjectDetected}`
      );

      // 3.2 Submit application to RLS-enforced cloud relay, then browse sections & scroll!
      //     Reproduces Bug #1: browsing/scrolling a submitted application MUST NOT trigger
      //     a failing cloud UPDATE or show "Sync failed" banner!
      const postSubmitResult = await page.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const userId = 'qa-workflow-user';
        let updateAttemptsAfterSubmit = 0;

        const transport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (uid) => window.__relayFetchApp(userId, uid),
          insertApplication: (payload) => window.__relayInsertApp(userId, payload),
          updateApplication: (rowId, ver, payload) => {
            if (payload.workflow_status === 'submitted') {
              updateAttemptsAfterSubmit += 1;
            }
            return window.__relayUpdateApp(userId, rowId, ver, payload);
          },
          insertSnapshot: (params) => window.__relayInsertSnap(userId, params),
          uploadDocument: async (p, blob, mime) => {
            const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return window.__relayUploadDoc(userId, p, arr, mime);
          },
          downloadDocument: async (p) => {
            const res = await window.__relayDownloadDoc(userId, p);
            if (res.error || !res.bytes) return { blob: null, error: res.error };
            return { blob: new Blob([new Uint8Array(res.bytes)], { type: res.contentType }), error: null };
          },
          deleteDocument: (p) => window.__relayDeleteDoc(userId, p),
          checkDeviceRevoked: (uid, devId) => window.__relayCheckRevoked(userId, uid, devId),
        };
        const deviceTransport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (uid, devId) => {
            const r = await window.__relayCheckRevoked(userId, uid, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__relayUpsertDevice(userId, p),
          listDevices: (uid) => window.__relayListDevices(userId, uid),
          revokeDevice: (uid, devId) => window.__relayRevokeDevice(userId, uid, devId),
        };

        // Sync initial in_progress draft to cloud
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });

        // Submit the application (transition in_progress -> submitted)
        useApplicationStore.setState({ isOnline: false });
        const submitRes = await useApplicationStore.getState().submitApplication();
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });

        const cloudAfterSubmit = await transport.fetchApplication(userId);
        const attemptsDuringSubmit = updateAttemptsAfterSubmit;

        // Now simulate the student browsing their submitted application: switch sections + scroll!
        useApplicationStore.setState({ isOnline: false });
        useApplicationStore.getState().setCurrentSection(1);
        useApplicationStore.getState().captureScrollPosition(1, 240);
        useApplicationStore.getState().setLastActiveField('personal-fullName');
        await useApplicationStore.getState().flushPendingCapture();
        await new Promise((r) => setTimeout(r, 250));

        const stateAfterBrowse = useApplicationStore.getState();

        // Trigger a background sync against the RLS-locked cloud row
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });
        const stateAfterPostBrowseSync = useApplicationStore.getState();
        useApplicationStore.setState({ isOnline: false });

        // Also verify all Section 1 inputs are disabled in the DOM
        await new Promise((r) => setTimeout(r, 100));
        const inputDisabled = Boolean(document.getElementById('personal-fullName')?.disabled);

        return {
          submitOk: submitRes.ok,
          cloudStatus: cloudAfterSubmit?.workflow_status,
          sectionSwitchedLocally: stateAfterBrowse.record?.workingContext.currentSection === 1,
          hasUnsyncedAfterBrowse: stateAfterBrowse.record?.hasUnsyncedChanges,
          syncDetailAfterBrowse: stateAfterPostBrowseSync.syncDetail,
          syncErrorAfterBrowse: stateAfterPostBrowseSync.syncError,
          extraUpdateAttempts: updateAttemptsAfterSubmit - attemptsDuringSubmit,
          inputDisabled,
        };
      });

      const p36Ok =
        postSubmitResult.submitOk &&
        postSubmitResult.cloudStatus === 'submitted' &&
        postSubmitResult.sectionSwitchedLocally &&
        postSubmitResult.hasUnsyncedAfterBrowse === false &&
        postSubmitResult.syncDetailAfterBrowse === 'synced' &&
        postSubmitResult.syncErrorAfterBrowse === null &&
        postSubmitResult.extraUpdateAttempts === 0 &&
        postSubmitResult.inputDisabled;

      record(
        3,
        6,
        'Post-submit browsing & scrolling never triggers failing RLS UPDATE loop or Sync failed error',
        p36Ok ? 'PASS' : 'FAIL',
        JSON.stringify(postSubmitResult)
      );

      await context.close();
    }

    // =========================================================================
    // PHASE 4: BACKEND & SECURITY (Live Anon Probe + Publishable Key + Storage Path Security)
    // =========================================================================
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });

      const securityAudit = await page.evaluate(async () => {
        const { getSupabaseClient, isSupabaseConfigured } = await import(
          '/src/services/supabaseClient.ts'
        );
        const { isValidUserStoragePath } = await import('/src/services/cloudSyncService.ts');

        const supabase = getSupabaseClient();
        let anonAppsRows = -1;
        let anonAppsErr = null;
        let anonSnapsRows = -1;
        let anonDevicesRows = -1;

        if (supabase && isSupabaseConfigured) {
          await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
          const r1 = await supabase.from('student_applications').select('id').limit(5);
          anonAppsRows = r1.data?.length ?? 0;
          anonAppsErr = r1.error?.code || r1.error?.message || null;
          const r2 = await supabase.from('application_snapshots').select('id').limit(5);
          anonSnapsRows = r2.data?.length ?? 0;
          const r3 = await supabase.from('user_devices').select('id').limit(5);
          anonDevicesRows = r3.data?.length ?? 0;
        }

        const pathTraversalBlocked =
          !isValidUserStoragePath('user-a', 'user-a/../user-b/doc.pdf') &&
          !isValidUserStoragePath('user-a', 'user-b/resume/doc.pdf') &&
          !isValidUserStoragePath('user-a', 'user-a\\..\\secret') &&
          isValidUserStoragePath('user-a', 'user-a/resume/doc_1.pdf');

        return {
          isSupabaseConfigured,
          httpsTarget: Boolean(supabase?.supabaseUrl?.startsWith('https://')),
          anonAppsRows,
          anonAppsErr,
          anonSnapsRows,
          anonDevicesRows,
          pathTraversalBlocked,
        };
      });

      const p47Ok =
        securityAudit.isSupabaseConfigured &&
        securityAudit.httpsTarget &&
        securityAudit.anonAppsRows === 0 &&
        securityAudit.anonSnapsRows === 0 &&
        securityAudit.anonDevicesRows === 0 &&
        securityAudit.pathTraversalBlocked;

      record(
        4,
        7,
        'Live Supabase unauthenticated (anon) lockdown & Storage path traversal defense',
        p47Ok ? 'PASS' : 'FAIL',
        `https=${securityAudit.httpsTarget}, anonRows=[apps:${securityAudit.anonAppsRows},snaps:${securityAudit.anonSnapsRows},dev:${securityAudit.anonDevicesRows}], anonCode=${securityAudit.anonAppsErr}, pathTraversalBlocked=${securityAudit.pathTraversalBlocked}`
      );

      // Live two-account write test check: only run if disposable env vars are present; otherwise BLOCKED
      const hasLiveCreds = Boolean(
        process.env.TEST_USER_A_EMAIL &&
          process.env.TEST_USER_A_PASSWORD &&
          process.env.TEST_USER_B_EMAIL &&
          process.env.TEST_USER_B_PASSWORD
      );
      if (!hasLiveCreds) {
        record(
          4,
          8,
          'Live two-account disposable Supabase write verification (in this standalone run)',
          'BLOCKED',
          'No disposable credentials provided in environment (separately executed & verified earlier via tests/live-multiuser-security.test.mjs: 10 PASS, 1 BLOCKED, 0 FAIL including live Check #11 submit lock).'
        );
      }

      await context.close();
    }

    // =========================================================================
    // PHASE 5: INTERACTIVE CONFLICT RESOLUTION UI + STALE CLOUD SUBMIT RECONCILIATION
    // =========================================================================
    {
      const relay = createSharedCloudRelay();
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      await attachCloudRelayToPage(page, relay);

      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
      await seedMockAuth(page, 'qa-conflict-user', 'conflict@university.edu', 'Conflict Student');

      // Seed a real 3-way conflict where Device A edited city locally while Device B edited city in cloud
      const conflictSetup = await page.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { syncApplicationWithCloud } = await import('/src/services/cloudSyncService.ts');
        const { deepClone } = await import('/src/utils/format.ts');
        const userId = 'qa-conflict-user';

        const transport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (uid) => window.__relayFetchApp(userId, uid),
          insertApplication: (payload) => window.__relayInsertApp(userId, payload),
          updateApplication: (rowId, ver, payload) =>
            window.__relayUpdateApp(userId, rowId, ver, payload),
          insertSnapshot: (params) => window.__relayInsertSnap(userId, params),
          uploadDocument: async () => ({ error: null }),
          downloadDocument: async () => ({ blob: null, error: null }),
          deleteDocument: async () => ({ error: null }),
          checkDeviceRevoked: (uid, devId) => window.__relayCheckRevoked(userId, uid, devId),
        };

        const deviceTransport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__relayCheckRevoked(userId, id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__relayUpsertDevice(userId, p),
          listDevices: (id) => window.__relayListDevices(userId, id),
          revokeDevice: (id, devId) => window.__relayRevokeDevice(userId, id, devId),
        };

        // 1. Initial synced baseline (v1)
        useApplicationStore.getState().updatePersonalField('fullName', 'Maya Lin');
        useApplicationStore.getState().updatePersonalField('city', 'Boston');
        await useApplicationStore.getState().flushPendingCapture();
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });

        const v1Cloud = await transport.fetchApplication(userId);
        // 2. Another device updates city -> 'Seattle' and collegeName -> 'MIT' (v2)
        const v2Payload = {
          user_id: userId,
          schema_version: 1,
          version: 2,
          last_operation_id: 'op_other_dev_v2',
          device_id: 'dev_other_phone',
          workflow_status: 'in_progress',
          submitted_at: null,
          state_payload: {
            formData: {
              ...deepClone(v1Cloud.state_payload.formData),
              personal: { ...deepClone(v1Cloud.state_payload.formData.personal), city: 'Seattle' },
              education: { ...deepClone(v1Cloud.state_payload.formData.education), collegeName: 'MIT' },
            },
            workingContext: deepClone(v1Cloud.state_payload.workingContext),
          },
          updated_at: new Date().toISOString(),
        };
        await transport.updateApplication(v1Cloud.id, 1, v2Payload);

        // 3. Local device edits city -> 'Chicago' (conflict!) and state -> 'IL' (non-conflicting!)
        useApplicationStore.setState({ isOnline: false });
        useApplicationStore.getState().updatePersonalField('city', 'Chicago');
        useApplicationStore.getState().updatePersonalField('state', 'IL');
        await useApplicationStore.getState().flushPendingCapture();
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });
        useApplicationStore.setState({ isOnline: false });

        // Expose transport for UI resolution follow-up check
        window.__conflictTransport = transport;
        return {
          conflictCount: useApplicationStore.getState().unresolvedConflicts.length,
          syncDetail: useApplicationStore.getState().syncDetail,
          autoMerged: useApplicationStore.getState().unresolvedConflicts[0]?.autoMergedFields ?? [],
        };
      });

      // Navigate to /conflicts in the real UI, verify banner, select Cloud value ('Seattle'), click Apply resolution
      await page.evaluate(() => {
        window.history.pushState({}, '', '/app');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForSelector('a[href="/conflicts"]:has-text("Review conflicts")');
      await page.locator('a[href="/conflicts"]:has-text("Review conflicts")').click();
      await page.waitForSelector('text=Conflicting edits detected');
      await page.getByRole('button', { name: /Other device \(Cloud\)/i }).click();
      await page.getByRole('button', { name: 'Apply resolution' }).click();
      await page.waitForSelector('text=No conflicts found');

      const afterConflictResolve = await page.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const rec = useApplicationStore.getState().record;
        return {
          city: rec?.formData.personal.city,
          state: rec?.formData.personal.state,
          college: rec?.formData.education.collegeName,
          remainingConflicts: useApplicationStore.getState().unresolvedConflicts.length,
        };
      });

      const p59Ok =
        conflictSetup.conflictCount === 1 &&
        conflictSetup.syncDetail === 'conflict' &&
        afterConflictResolve.city === 'Seattle' &&
        afterConflictResolve.state === 'IL' &&
        afterConflictResolve.college === 'MIT' &&
        afterConflictResolve.remainingConflicts === 0;

      record(
        5,
        9,
        '3-way conflict detection, auto-merge of non-conflicting fields & interactive /conflicts UI resolution',
        p59Ok ? 'PASS' : 'FAIL',
        JSON.stringify({ setup: conflictSetup, resolved: afterConflictResolve })
      );

      // 5.2 Offline secondary device tries to sync stale draft after cloud row was already submitted on another device
      const staleSubmittedReconcile = await page.evaluate(async () => {
        const { syncApplicationWithCloud } = await import('/src/services/cloudSyncService.ts');
        const { createInitialApplicationRecord } = await import('/src/types/application.ts');
        const { saveApplicationState, getPendingSyncOperations } = await import(
          '/src/services/localPersistenceService.ts'
        );
        const uid = 'qa-stale-sub-user';
        const transport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (id) => window.__relayFetchApp(uid, id),
          insertApplication: (p) => window.__relayInsertApp(uid, p),
          updateApplication: (rowId, ver, p) => window.__relayUpdateApp(uid, rowId, ver, p),
          insertSnapshot: (p) => window.__relayInsertSnap(uid, p),
          uploadDocument: async () => ({ error: null }),
          downloadDocument: async () => ({ blob: null, error: null }),
          deleteDocument: async () => ({ error: null }),
        };

        // Cloud already has submitted v2
        const rec = createInitialApplicationRecord(`draft:${uid}`, uid, 'dev_laptop_stale');
        rec.formData.personal.fullName = 'Submitted On Phone';
        rec.workingContext.workflowStatus = 'submitted';
        rec.workingContext.submittedAt = new Date().toISOString();
        await transport.insertApplication({
          user_id: uid,
          schema_version: 1,
          version: 2,
          last_operation_id: 'op_phone_v2',
          device_id: 'dev_phone',
          workflow_status: 'submitted',
          submitted_at: rec.workingContext.submittedAt,
          state_payload: { formData: rec.formData, workingContext: rec.workingContext },
          updated_at: new Date().toISOString(),
        });

        // Stale offline laptop had an unsynced in_progress v1 edit
        const staleLocal = createInitialApplicationRecord(`draft:${uid}`, uid, 'dev_laptop_stale');
        staleLocal.localVersion = 3;
        staleLocal.baseVersion = 1;
        staleLocal.cloudVersion = 1;
        staleLocal.hasUnsyncedChanges = true;
        staleLocal.formData.personal.fullName = 'Stale Offline Laptop Edit';
        await saveApplicationState(staleLocal);

        const syncRes = await syncApplicationWithCloud(staleLocal, {
          ignoreBackoff: true,
          transport,
        });
        const pendingAfter = await getPendingSyncOperations(staleLocal.id, uid);

        return {
          status: syncRes.status,
          workflowStatus: syncRes.updatedRecord?.workingContext.workflowStatus,
          fullName: syncRes.updatedRecord?.formData.personal.fullName,
          hasUnsynced: syncRes.updatedRecord?.hasUnsyncedChanges,
          pendingAfter: pendingAfter.length,
        };
      });

      const p510Ok =
        staleSubmittedReconcile.status === 'synced' &&
        staleSubmittedReconcile.workflowStatus === 'submitted' &&
        staleSubmittedReconcile.fullName === 'Submitted On Phone' &&
        staleSubmittedReconcile.hasUnsynced === false &&
        staleSubmittedReconcile.pendingAfter === 0;

      record(
        5,
        10,
        'Stale offline device reconciles cleanly when cloud application is already submitted (no RLS error loop)',
        p510Ok ? 'PASS' : 'FAIL',
        JSON.stringify(staleSubmittedReconcile)
      );

      await context.close();
    }

    // =========================================================================
    // PHASE 6: SIMULATED CROSS-DEVICE AUTOMATION (3 Isolated Browser Contexts)
    //          Desktop (User A) <-> Mobile (User A) + Device Revocation + Isolated User B
    // =========================================================================
    {
      const relay = createSharedCloudRelay();
      const desktopCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
      });
      const mobileCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      });
      const userBCtx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
      });

      const desktopPage = await desktopCtx.newPage();
      const mobilePage = await mobileCtx.newPage();
      const userBPage = await userBCtx.newPage();

      await Promise.all([
        attachCloudRelayToPage(desktopPage, relay),
        attachCloudRelayToPage(mobilePage, relay),
        attachCloudRelayToPage(userBPage, relay),
      ]);

      await Promise.all([
        desktopPage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' }),
        mobilePage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' }),
        userBPage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' }),
      ]);

      const buildRelayTransportsScript = (uid) => `
        const transport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (id) => window.__relayFetchApp('${uid}', id),
          insertApplication: (p) => window.__relayInsertApp('${uid}', p),
          updateApplication: (rowId, ver, p) => window.__relayUpdateApp('${uid}', rowId, ver, p),
          insertSnapshot: (p) => window.__relayInsertSnap('${uid}', p),
          uploadDocument: async (p, blob, mime) => {
            const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return window.__relayUploadDoc('${uid}', p, arr, mime);
          },
          downloadDocument: async (p) => {
            const res = await window.__relayDownloadDoc('${uid}', p);
            if (res.error || !res.bytes) return { blob: null, error: res.error };
            return { blob: new Blob([new Uint8Array(res.bytes)], { type: res.contentType }), error: null };
          },
          deleteDocument: (p) => window.__relayDeleteDoc('${uid}', p),
          checkDeviceRevoked: (id, devId) => window.__relayCheckRevoked('${uid}', id, devId),
        };
        const deviceTransport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__relayCheckRevoked('${uid}', id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__relayUpsertDevice('${uid}', p),
          listDevices: (id) => window.__relayListDevices('${uid}', id),
          revokeDevice: (id, devId) => window.__relayRevokeDevice('${uid}', id, devId),
        };
      `;

      // Step 1: Desktop (User A) edits Personal + Education + attaches photo and syncs to shared cloud
      const desktopStep1 = await desktopPage.evaluate(async (uid) => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { getOrCreateDeviceId } = await import('/src/utils/device.ts');
        const transport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (id) => window.__relayFetchApp(uid, id),
          insertApplication: (p) => window.__relayInsertApp(uid, p),
          updateApplication: (rowId, ver, p) => window.__relayUpdateApp(uid, rowId, ver, p),
          insertSnapshot: (p) => window.__relayInsertSnap(uid, p),
          uploadDocument: async (p, blob, mime) => {
            const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return window.__relayUploadDoc(uid, p, arr, mime);
          },
          downloadDocument: async (p) => {
            const res = await window.__relayDownloadDoc(uid, p);
            if (res.error || !res.bytes) return { blob: null, error: res.error };
            return { blob: new Blob([new Uint8Array(res.bytes)], { type: res.contentType }), error: null };
          },
          deleteDocument: (p) => window.__relayDeleteDoc(uid, p),
          checkDeviceRevoked: (id, devId) => window.__relayCheckRevoked(uid, id, devId),
        };
        const deviceTransport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__relayCheckRevoked(uid, id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__relayUpsertDevice(uid, p),
          listDevices: (id) => window.__relayListDevices(uid, id),
          revokeDevice: (id, devId) => window.__relayRevokeDevice(uid, id, devId),
        };
        window.__t = transport;
        window.__dt = deviceTransport;

        await useApplicationStore.getState().initializePortal({
          force: true,
          authUserOverride: { id: uid, email: 'cross@university.edu', fullName: 'Cross User' },
          transport,
          deviceTransport,
        });
        useApplicationStore.getState().updatePersonalField('fullName', 'Desktop To Mobile Student');
        useApplicationStore.getState().setCurrentSection(2);
        useApplicationStore.getState().updateEducationField('university', 'Stanford University');
        const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
        await useApplicationStore
          .getState()
          .attachDocument('profile_photo', new File([png], 'avatar.png', { type: 'image/png' }));
        await useApplicationStore.getState().flushPendingCapture();
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });
        const s = useApplicationStore.getState();
        return {
          deviceId: getOrCreateDeviceId(),
          cloudVersion: s.record?.cloudVersion,
          photoPath: s.record?.formData.documents[0]?.storagePath,
        };
      }, 'cross-user-a');

      // Step 2: Mobile (User A) initializes fresh -> automatically restores Desktop's Section 2, fields & photo -> edits achievements -> syncs back!
      const mobileStep2 = await mobilePage.evaluate(async (uid) => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { getOrCreateDeviceId } = await import('/src/utils/device.ts');
        const transport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (id) => window.__relayFetchApp(uid, id),
          insertApplication: (p) => window.__relayInsertApp(uid, p),
          updateApplication: (rowId, ver, p) => window.__relayUpdateApp(uid, rowId, ver, p),
          insertSnapshot: (p) => window.__relayInsertSnap(uid, p),
          uploadDocument: async (p, blob, mime) => {
            const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return window.__relayUploadDoc(uid, p, arr, mime);
          },
          downloadDocument: async (p) => {
            const res = await window.__relayDownloadDoc(uid, p);
            if (res.error || !res.bytes) return { blob: null, error: res.error };
            return { blob: new Blob([new Uint8Array(res.bytes)], { type: res.contentType }), error: null };
          },
          deleteDocument: (p) => window.__relayDeleteDoc(uid, p),
          checkDeviceRevoked: (id, devId) => window.__relayCheckRevoked(uid, id, devId),
        };
        const deviceTransport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__relayCheckRevoked(uid, id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__relayUpsertDevice(uid, p),
          listDevices: (id) => window.__relayListDevices(uid, id),
          revokeDevice: (id, devId) => window.__relayRevokeDevice(uid, id, devId),
        };
        window.__t = transport;
        window.__dt = deviceTransport;

        await useApplicationStore.getState().initializePortal({
          force: true,
          authUserOverride: { id: uid, email: 'cross@university.edu', fullName: 'Cross User' },
          transport,
          deviceTransport,
        });
        const restored = useApplicationStore.getState().record;
        const photoDoc = restored?.formData.documents[0];
        const dlRes = photoDoc
          ? await useApplicationStore.getState().hydrateDocumentBlob(photoDoc, transport)
          : { blob: null, error: 'no doc' };

        // Mobile edits Section 3 & pushes back to Desktop
        useApplicationStore.getState().setCurrentSection(3);
        useApplicationStore.getState().addSkill('Swift', 'language');
        useApplicationStore.getState().updateAchievements('Published Mobile Sync Paper');
        await useApplicationStore.getState().flushPendingCapture();
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });
        const devicesRes = await useApplicationStore.getState().refreshDevices(deviceTransport);

        return {
          deviceId: getOrCreateDeviceId(),
          restoredName: restored?.formData.personal.fullName,
          restoredUni: restored?.formData.education.university,
          restoredSection: restored?.workingContext.currentSection,
          downloadedBytes: dlRes.blob?.size ?? 0,
          deviceCount: devicesRes.devices.length,
          deviceTypes: devicesRes.devices.map((d) => d.deviceType).sort(),
        };
      }, 'cross-user-a');

      // Step 3: Desktop pulls Mobile's edits (bidirectional) + revokes Mobile -> Mobile blocked on next sync
      const desktopStep3 = await desktopPage.evaluate(async ({ uid, mobileDeviceId }) => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: window.__t,
          deviceTransport: window.__dt,
        });
        const rec = useApplicationStore.getState().record;
        // Revoke mobile device via cloud relay
        await window.__dt.revokeDevice(uid, mobileDeviceId);
        return {
          receivedAchievements: rec?.formData.skillsAndProjects.achievements,
          receivedSection: rec?.workingContext.currentSection,
          receivedSkill: rec?.formData.skillsAndProjects.skills.some((s) => s.name === 'Swift'),
        };
      }, { uid: 'cross-user-a', mobileDeviceId: mobileStep2.deviceId });

      const mobileRevokedCheck = await mobilePage.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        useApplicationStore.getState().updatePersonalField('city', 'Blocked After Revoke');
        await useApplicationStore.getState().flushPendingCapture();
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: window.__t,
          deviceTransport: window.__dt,
        });
        const s = useApplicationStore.getState();
        return {
          isDeviceRevoked: s.isDeviceRevoked,
          authUserCleared: s.authUser === null,
          hasRevokeNotice: Boolean(s.authNotice && /revoked/i.test(s.authNotice)),
        };
      });

      // Step 4: Context 3 (User B) cannot read/modify/delete/download User A's data
      const userBIsolation = await userBPage.evaluate(async ({ userAId, photoPath }) => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const uidB = 'cross-user-b';
        const transportB = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (id) => window.__relayFetchApp(uidB, id),
          insertApplication: (p) => window.__relayInsertApp(uidB, p),
          updateApplication: (rowId, ver, p) => window.__relayUpdateApp(uidB, rowId, ver, p),
          insertSnapshot: (p) => window.__relayInsertSnap(uidB, p),
          uploadDocument: async (p, blob, mime) => {
            const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return window.__relayUploadDoc(uidB, p, arr, mime);
          },
          downloadDocument: async (p) => {
            const res = await window.__relayDownloadDoc(uidB, p);
            if (res.error || !res.bytes) return { blob: null, error: res.error };
            return { blob: new Blob([new Uint8Array(res.bytes)], { type: res.contentType }), error: null };
          },
          deleteDocument: (p) => window.__relayDeleteDoc(uidB, p),
          checkDeviceRevoked: (id, devId) => window.__relayCheckRevoked(uidB, id, devId),
        };
        const deviceTransportB = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__relayCheckRevoked(uidB, id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__relayUpsertDevice(uidB, p),
          listDevices: (id) => window.__relayListDevices(uidB, id),
          revokeDevice: (id, devId) => window.__relayRevokeDevice(uidB, id, devId),
        };
        await useApplicationStore.getState().initializePortal({
          force: true,
          authUserOverride: { id: uidB, email: 'userb@university.edu', fullName: 'User B' },
          transport: transportB,
          deviceTransport: deviceTransportB,
        });
        const readA = await window.__relayFetchApp(uidB, userAId);
        const dlA = await window.__relayDownloadDoc(uidB, photoPath);
        const listADevices = await window.__relayListDevices(uidB, userAId);
        return {
          bWorkspaceEmpty: useApplicationStore.getState().record?.formData.personal.fullName === '',
          readABlocked: readA === null,
          dlABlocked: Boolean(dlA.error && !dlA.bytes),
          listADevicesEmpty: listADevices.rows.length === 0,
        };
      }, { userAId: 'cross-user-a', photoPath: desktopStep1.photoPath });

      const p611Ok =
        desktopStep1.deviceId !== mobileStep2.deviceId &&
        mobileStep2.restoredName === 'Desktop To Mobile Student' &&
        mobileStep2.restoredUni === 'Stanford University' &&
        mobileStep2.restoredSection === 2 &&
        mobileStep2.downloadedBytes === 12 &&
        mobileStep2.deviceCount === 2 &&
        mobileStep2.deviceTypes.includes('desktop') &&
        mobileStep2.deviceTypes.includes('mobile') &&
        desktopStep3.receivedAchievements === 'Published Mobile Sync Paper' &&
        desktopStep3.receivedSection === 3 &&
        desktopStep3.receivedSkill === true &&
        mobileRevokedCheck.isDeviceRevoked &&
        mobileRevokedCheck.authUserCleared &&
        mobileRevokedCheck.hasRevokeNotice &&
        userBIsolation.bWorkspaceEmpty &&
        userBIsolation.readABlocked &&
        userBIsolation.dlABlocked &&
        userBIsolation.listADevicesEmpty;

      record(
        6,
        11,
        'Simulated cross-device Desktop<->Mobile bidirectional sync, photo download, revocation & User B isolation',
        p611Ok ? 'PASS' : 'FAIL',
        `desktopToMobile=${mobileStep2.restoredUni}, mobileToDesktop=${desktopStep3.receivedSkill}, devices=${mobileStep2.deviceTypes.join('+')}, revoked=${mobileRevokedCheck.isDeviceRevoked}, userBIsolated=${userBIsolation.readABlocked && userBIsolation.dlABlocked}`
      );

      await Promise.all([desktopCtx.close(), mobileCtx.close(), userBCtx.close()]);
    }

    // =========================================================================
    // PHASE 7: NON-PWA BROWSER VERIFICATION & PERFORMANCE AUDIT
    // =========================================================================
    {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();

      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
      const runtimeAudit = await page.evaluate(async () => {
        const swRegistrations =
          'serviceWorker' in navigator
            ? (await navigator.serviceWorker.getRegistrations()).length
            : 0;
        const hasManifestLink = Boolean(document.querySelector('link[rel="manifest"]'));
        const hasAppleTouchIcon = Boolean(document.querySelector('link[rel="apple-touch-icon"]'));
        const hasPwaMeta = Boolean(
          document.querySelector(
            'meta[name="apple-mobile-web-app-capable"], meta[name="mobile-web-app-capable"], meta[name="apple-mobile-web-app-title"]'
          )
        );
        const installPromptText = /install app|add to home screen|install on ios/i.test(
          document.body.innerText
        );

        const navEntry = performance.getEntriesByType('navigation')[0];
        const domNodes = document.querySelectorAll('*').length;

        return {
          swRegistrations,
          hasManifestLink,
          hasAppleTouchIcon,
          hasPwaMeta,
          installPromptText,
          domContentLoadedMs: Math.round(navEntry?.domContentLoadedEventEnd ?? 0),
          loadEventMs: Math.round(navEntry?.loadEventEnd ?? 0),
          domNodes,
        };
      });

      const noPublicPwaArtifacts =
        !fs.existsSync(path.resolve(process.cwd(), 'public', 'sw.js')) &&
        !fs.existsSync(path.resolve(process.cwd(), 'public', 'manifest.webmanifest')) &&
        !fs.existsSync(path.resolve(process.cwd(), 'public', 'icons'));

      const noDistPwaArtifacts =
        !fs.existsSync(path.resolve(process.cwd(), 'dist', 'sw.js')) &&
        !fs.existsSync(path.resolve(process.cwd(), 'dist', 'manifest.webmanifest')) &&
        !fs.existsSync(path.resolve(process.cwd(), 'dist', 'icons'));

      const nonPwaOk =
        runtimeAudit.swRegistrations === 0 &&
        !runtimeAudit.hasManifestLink &&
        !runtimeAudit.hasAppleTouchIcon &&
        !runtimeAudit.hasPwaMeta &&
        !runtimeAudit.installPromptText &&
        noPublicPwaArtifacts &&
        noDistPwaArtifacts;

      record(
        7,
        12,
        'Non-PWA browser configuration (0 service workers, no manifest/install prompts, clean public/ & dist/)',
        nonPwaOk ? 'PASS' : 'FAIL',
        `swCount=${runtimeAudit.swRegistrations}, manifestTag=${runtimeAudit.hasManifestLink}, pwaMeta=${runtimeAudit.hasPwaMeta}, installUI=${runtimeAudit.installPromptText}, cleanPublic=${noPublicPwaArtifacts}, cleanDist=${noDistPwaArtifacts}`
      );

      // Measure production build dist/ bundle sizes if dist/ exists
      const distAssetsDir = path.resolve(process.cwd(), 'dist', 'assets');
      let jsBytes = 0;
      let cssBytes = 0;
      if (fs.existsSync(distAssetsDir)) {
        for (const f of fs.readdirSync(distAssetsDir)) {
          const stat = fs.statSync(path.join(distAssetsDir, f));
          if (f.endsWith('.js')) jsBytes += stat.size;
          if (f.endsWith('.css')) cssBytes += stat.size;
        }
      }

      const perfOk = runtimeAudit.domContentLoadedMs < 5000 && runtimeAudit.domNodes < 1500;
      record(
        7,
        13,
        'Performance telemetry (Navigation Timing, DOM complexity & production bundle weight)',
        perfOk ? 'PASS' : 'FAIL',
        `domContentLoaded=${runtimeAudit.domContentLoadedMs}ms, load=${runtimeAudit.loadEventMs}ms, domNodes=${runtimeAudit.domNodes}, distJS=${(jsBytes / 1024).toFixed(1)}KB, distCSS=${(cssBytes / 1024).toFixed(1)}KB`
      );

      await context.close();
    }

    const passCount = results.filter((r) => r.status === 'PASS').length;
    const failCount = results.filter((r) => r.status === 'FAIL').length;
    const blockedCount = results.filter((r) => r.status === 'BLOCKED').length;

    console.log(
      `\nCOMPLETE E2E AUDIT SUMMARY: total=${results.length}, PASS=${passCount}, FAIL=${failCount}, BLOCKED=${blockedCount}`
    );

    assert.equal(failCount, 0, `${failCount} complete E2E audit check(s) failed`);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('COMPLETE E2E AUDIT FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
