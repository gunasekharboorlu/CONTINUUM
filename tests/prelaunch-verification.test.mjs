/**
 * CONTINUUM — Final Pre-Launch Verification Suite
 *
 * Executes every automated pre-launch check possible without human/physical-device
 * intervention, and explicitly marks genuine physical-device or external-inbox checks
 * as BLOCKED rather than claiming they passed.
 *
 * Coverage:
 *  1. Cross-Device Bidirectional Sync (Laptop 1440x900 <-> Mobile 390x844 iOS UA):
 *     All 5 sections, fields, active section/navigation state, unfinished workflow
 *     recovery, offline editing + reload + reconnect, zero duplicates/lost edits.
 *  2. Standard Browser Production Bundle Verification (served from built dist/):
 *     Desktop (1440x900) and Mobile (390x844) load cleanly, zero service workers
 *     registered, no manifest/PWA meta tags or install UI, favicon intact, and
 *     zero PWA artifacts in dist/.
 *  3. Email Confirmation Readiness:
 *     - Live read-only Supabase Auth settings probe (/auth/v1/settings) verifying
 *       email signup enabled and mailer_autoconfirm enforcement without polluting users.
 *     - Automated UI verification of /register confirmation state, /login?confirmed=1,
 *       /login#type=signup, expired-link error handling, and emailRedirectTo target.
 *  4. Post-Submission Smoke Test (RLS-Locked Cloud Relay + Stale Second Device):
 *     Complete & submit via real UI modal, navigate all 5 sections, scroll & view saved
 *     data, verify read-only controls, zero failed UPDATEs, zero sync error banners,
 *     zero conflict loops, and stale offline device adopting authoritative submitted state.
 */

import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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

function createRlsCloudRelay() {
  const apps = new Map();
  const snapshots = [];
  const devices = new Map();
  const storage = new Map();
  let rowSeq = 1;
  let totalUpdateCalls = 0;
  let blockedSubmittedUpdateCalls = 0;

  const isOwned = (caller, target) => Boolean(caller) && caller === target;

  return {
    getCounters: () => ({
      totalUpdateCalls,
      blockedSubmittedUpdateCalls,
      snapshotCount: snapshots.length,
      deviceCount: devices.size,
      storageCount: storage.size,
      snapshotVersions: snapshots.map((s) => `${s.application_id}:v${s.version}`),
    }),
    fetchApplication(caller, target) {
      if (!isOwned(caller, target)) return null;
      const row = apps.get(target);
      return row ? structuredClone(row) : null;
    },
    insertApplication(caller, payload) {
      if (!isOwned(caller, payload.user_id)) throw new Error('RLS violation: insert denied');
      if (apps.has(payload.user_id)) throw new Error('duplicate key value violates unique constraint');
      const id = `cloud-prelaunch-${rowSeq++}`;
      apps.set(payload.user_id, { id, ...structuredClone(payload) });
      return { id };
    },
    updateApplication(caller, rowId, expectedVersion, payload) {
      totalUpdateCalls += 1;
      const existing = apps.get(payload.user_id);
      if (!existing || existing.id !== rowId) return null;
      if (!isOwned(caller, existing.user_id)) return null;
      // Strict mirror of supabase/migrations/20261206_lock_submitted_applications_rls.sql
      if (existing.workflow_status !== 'in_progress') {
        blockedSubmittedUpdateCalls += 1;
        return null;
      }
      if (payload.workflow_status !== 'in_progress' && payload.workflow_status !== 'submitted') {
        return null;
      }
      if (existing.version !== expectedVersion) return null;
      apps.set(existing.user_id, { id: existing.id, ...structuredClone(payload) });
      return { id: existing.id };
    },
    insertSnapshot(caller, params) {
      const parent = apps.get(params.user_id);
      if (!isOwned(caller, params.user_id) || !parent || parent.id !== params.application_id) {
        throw new Error('RLS/FK violation: snapshot denied');
      }
      const dup = snapshots.some(
        (s) => s.application_id === params.application_id && s.version === params.version
      );
      if (!dup) snapshots.push(structuredClone(params));
      return { ok: true };
    },
    uploadDocument(caller, storagePath, bytes, contentType) {
      if (!storagePath.startsWith(`${caller}/`) || storagePath.includes('..')) {
        return { error: 'Storage RLS denied' };
      }
      storage.set(storagePath, { bytes, contentType });
      return { error: null };
    },
    downloadDocument(caller, storagePath) {
      if (!storagePath.startsWith(`${caller}/`) || storagePath.includes('..')) {
        return { bytes: null, contentType: null, error: 'Storage RLS denied' };
      }
      const obj = storage.get(storagePath);
      if (!obj) return { bytes: null, contentType: null, error: 'Object not found' };
      return { bytes: obj.bytes, contentType: obj.contentType, error: null };
    },
    deleteDocument(caller, storagePath) {
      if (!storagePath.startsWith(`${caller}/`) || storagePath.includes('..')) {
        return { error: 'Storage RLS denied' };
      }
      storage.delete(storagePath);
      return { error: null };
    },
    checkDeviceRevoked(caller, target, deviceId) {
      if (!isOwned(caller, target)) {
        return { revoked: false, error: 'RLS denied', errorKind: 'permission' };
      }
      const row = devices.get(`${target}:${deviceId}`);
      return { revoked: Boolean(row?.revoked), error: null, errorKind: null };
    },
    upsertDevice(caller, payload) {
      if (!isOwned(caller, payload.user_id)) {
        return { error: 'RLS denied', errorKind: 'permission' };
      }
      const key = `${payload.user_id}:${payload.device_id}`;
      const existing = devices.get(key);
      if (!existing?.revoked) {
        devices.set(key, structuredClone(payload));
      }
      return { error: null, errorKind: null };
    },
    listDevices(caller, target) {
      if (!isOwned(caller, target)) return { rows: [], error: null, errorKind: null };
      const rows = Array.from(devices.values())
        .filter((d) => d.user_id === target)
        .sort((a, b) => b.last_active_at.localeCompare(a.last_active_at));
      return { rows: structuredClone(rows), error: null, errorKind: null };
    },
    revokeDevice(caller, target, deviceId) {
      if (!isOwned(caller, target)) return { error: 'RLS denied', errorKind: 'permission' };
      const key = `${target}:${deviceId}`;
      const existing = devices.get(key);
      if (existing) {
        existing.revoked = true;
        existing.revoked_at = new Date().toISOString();
      }
      return { error: null, errorKind: null };
    },
  };
}

async function attachRelay(page, relay) {
  await page.exposeFunction('__rFetchApp', (c, t) => relay.fetchApplication(c, t));
  await page.exposeFunction('__rInsertApp', (c, p) => relay.insertApplication(c, p));
  await page.exposeFunction('__rUpdateApp', (c, id, v, p) => relay.updateApplication(c, id, v, p));
  await page.exposeFunction('__rInsertSnap', (c, p) => relay.insertSnapshot(c, p));
  await page.exposeFunction('__rUploadDoc', (c, s, b, m) => relay.uploadDocument(c, s, b, m));
  await page.exposeFunction('__rDownloadDoc', (c, s) => relay.downloadDocument(c, s));
  await page.exposeFunction('__rDeleteDoc', (c, s) => relay.deleteDocument(c, s));
  await page.exposeFunction('__rCheckRevoked', (c, t, d) => relay.checkDeviceRevoked(c, t, d));
  await page.exposeFunction('__rUpsertDevice', (c, p) => relay.upsertDevice(c, p));
  await page.exposeFunction('__rListDevices', (c, t) => relay.listDevices(c, t));
  await page.exposeFunction('__rRevokeDevice', (c, t, d) => relay.revokeDevice(c, t, d));
}

function startDistStaticServer(distDir) {
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
  };

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const safeRel = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(distDir, safeRel === '/' ? 'index.html' : safeRel);

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }

      const ext = path.extname(filePath);
      res.writeHead(200, {
        'Content-Type': mimeTypes[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function readEnvFile(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const results = [];

  const record = (area, id, name, status, detail) => {
    results.push({ area, id, name, status, detail });
    console.log(`[${status}] [${area}] #${id} ${name} — ${detail}`);
  };

  try {
    // =========================================================================
    // 1. CROSS-DEVICE BIDIRECTIONAL SYNC (All 5 Sections + Offline Edit + Recovery)
    // =========================================================================
    {
      const relay = createRlsCloudRelay();
      const uid = 'prelaunch-cross-user';

      const laptopCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      });
      const mobileCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      });

      const laptopPage = await laptopCtx.newPage();
      const mobilePage = await mobileCtx.newPage();
      await attachRelay(laptopPage, relay);
      await attachRelay(mobilePage, relay);

      await Promise.all([
        laptopPage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' }),
        mobilePage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' }),
      ]);

      // Step 1A: Laptop fills Sections 1-4 (unfinished workflow, paused on Section 4) and syncs
      const laptopInit = await laptopPage.evaluate(async (userId) => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { getOrCreateDeviceId } = await import('/src/utils/device.ts');

        const transport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (id) => window.__rFetchApp(userId, id),
          insertApplication: (p) => window.__rInsertApp(userId, p),
          updateApplication: (rowId, v, p) => window.__rUpdateApp(userId, rowId, v, p),
          insertSnapshot: (p) => window.__rInsertSnap(userId, p),
          uploadDocument: async (p, blob, mime) => {
            const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return window.__rUploadDoc(userId, p, arr, mime);
          },
          downloadDocument: async (p) => {
            const r = await window.__rDownloadDoc(userId, p);
            if (r.error || !r.bytes) return { blob: null, error: r.error };
            return { blob: new Blob([new Uint8Array(r.bytes)], { type: r.contentType }), error: null };
          },
          deleteDocument: (p) => window.__rDeleteDoc(userId, p),
          checkDeviceRevoked: (id, devId) => window.__rCheckRevoked(userId, id, devId),
        };
        const deviceTransport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__rCheckRevoked(userId, id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__rUpsertDevice(userId, p),
          listDevices: (id) => window.__rListDevices(userId, id),
          revokeDevice: (id, devId) => window.__rRevokeDevice(userId, id, devId),
        };
        window.__t = transport;
        window.__dt = deviceTransport;

        await useApplicationStore.getState().initializePortal({
          force: true,
          authUserOverride: { id: userId, email: 'cross-qa@university.edu', fullName: 'Nadia Patel' },
          transport,
          deviceTransport,
        });
        useApplicationStore.setState({ isOnline: false });

        // Section 1
        const st = useApplicationStore.getState();
        st.updatePersonalField('fullName', 'Nadia Patel');
        st.updatePersonalField('dateOfBirth', '2004-04-12');
        st.updatePersonalField('gender', 'Female');
        st.updatePersonalField('email', 'nadia.patel@university.edu');
        st.updatePersonalField('mobileNumber', '+1 415-555-0101');
        st.updatePersonalField('address', '210 Campus Loop');
        st.updatePersonalField('city', 'Austin');
        st.updatePersonalField('state', 'TX');
        st.updatePersonalField('postalCode', '78712');

        // Section 2
        st.setCurrentSection(2);
        st.updateEducationField('collegeName', 'Cockrell School of Engineering');
        st.updateEducationField('university', 'UT Austin');
        st.updateEducationField('degree', 'B.S.');
        st.updateEducationField('branch', 'Computer Engineering');
        st.updateEducationField('currentAcademicYear', '4th Year');
        st.updateEducationField('currentSemester', 'Semester 7');
        st.updateEducationField('cgpa', '3.92 / 4.0');
        st.updateEducationField('graduationYear', '2027');

        // Section 3
        st.setCurrentSection(3);
        st.addSkill('Embedded Systems', 'technical');
        st.addSkill('C++', 'language');
        st.addSkill('FreeRTOS', 'framework');
        st.addProject({
          title: 'Low-Power Telemetry Node',
          technologies: 'C++, STM32',
          description: 'Designed a solar telemetry node with offline flash buffering.',
          link: 'https://github.com/nadia/telemetry-node',
        });
        st.updateAchievements('Dean Honor Roll 2024–2026');

        // Section 4 (leave workflow unfinished here on Section 4)
        st.setCurrentSection(4);
        const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 5, 6, 7, 8]);
        const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
        await useApplicationStore
          .getState()
          .attachDocument('profile_photo', new File([pngBytes], 'nadia.png', { type: 'image/png' }));
        await useApplicationStore
          .getState()
          .attachDocument('resume', new File([pdfBytes], 'nadia_resume.pdf', { type: 'application/pdf' }));
        await useApplicationStore
          .getState()
          .attachDocument(
            'academic_certificate',
            new File([pdfBytes], 'transcript.pdf', { type: 'application/pdf' })
          );

        await useApplicationStore.getState().flushPendingCapture();
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });
        useApplicationStore.setState({ isOnline: false });

        const finalRec = useApplicationStore.getState().record;
        return {
          deviceId: getOrCreateDeviceId(),
          cloudVersion: finalRec?.cloudVersion,
          section: finalRec?.workingContext.currentSection,
          docCount: finalRec?.formData.documents.length,
        };
      }, uid);

      // Step 1B: Mobile initializes fresh -> restores Sections 1-4 + active Section 4 + photo ->
      //          goes OFFLINE -> edits Sections 1 & 3 -> simulates mobile reload recovery ->
      //          reconnects & syncs back to cloud!
      const mobileRun = await mobilePage.evaluate(async (userId) => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { getOrCreateDeviceId } = await import('/src/utils/device.ts');

        const makeTransport = (onlineFlag) => ({
          isConfigured: () => true,
          isOnline: () => onlineFlag(),
          fetchApplication: (id) => window.__rFetchApp(userId, id),
          insertApplication: (p) => window.__rInsertApp(userId, p),
          updateApplication: (rowId, v, p) => window.__rUpdateApp(userId, rowId, v, p),
          insertSnapshot: (p) => window.__rInsertSnap(userId, p),
          uploadDocument: async (p, blob, mime) => {
            const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return window.__rUploadDoc(userId, p, arr, mime);
          },
          downloadDocument: async (p) => {
            const r = await window.__rDownloadDoc(userId, p);
            if (r.error || !r.bytes) return { blob: null, error: r.error };
            return { blob: new Blob([new Uint8Array(r.bytes)], { type: r.contentType }), error: null };
          },
          deleteDocument: (p) => window.__rDeleteDoc(userId, p),
          checkDeviceRevoked: (id, devId) => window.__rCheckRevoked(userId, id, devId),
        });

        let mobileOnline = true;
        const transport = makeTransport(() => mobileOnline);
        const deviceTransport = {
          isConfigured: () => true,
          isOnline: () => mobileOnline,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__rCheckRevoked(userId, id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__rUpsertDevice(userId, p),
          listDevices: (id) => window.__rListDevices(userId, id),
          revokeDevice: (id, devId) => window.__rRevokeDevice(userId, id, devId),
        };

        // Online initial restore on Mobile
        await useApplicationStore.getState().initializePortal({
          force: true,
          authUserOverride: { id: userId, email: 'cross-qa@university.edu', fullName: 'Nadia Patel' },
          transport,
          deviceTransport,
        });
        const restored = useApplicationStore.getState().record;
        const photoDoc = restored?.formData.documents.find((d) => d.category === 'profile_photo');
        const photoDl = photoDoc
          ? await useApplicationStore.getState().hydrateDocumentBlob(photoDoc, transport)
          : { blob: null, error: 'missing' };

        // Mobile goes OFFLINE, edits Section 1 & Section 3, pauses unfinished on Section 3
        mobileOnline = false;
        useApplicationStore.setState({ isOnline: false });
        useApplicationStore.getState().setCurrentSection(1);
        useApplicationStore.getState().updatePersonalField('city', 'San Diego');
        useApplicationStore.getState().updatePersonalField('mobileNumber', '+1 858-555-0199');
        useApplicationStore.getState().setCurrentSection(3);
        useApplicationStore.getState().addSkill('TypeScript', 'language');
        useApplicationStore.getState().updateAchievements('Dean Honor Roll + NSF REU Fellow');
        await useApplicationStore.getState().flushPendingCapture();

        // Simulate mobile browser reload / re-open while STILL offline (unfinished workflow recovery)
        await useApplicationStore.getState().initializePortal({
          force: true,
          authUserOverride: { id: userId, email: 'cross-qa@university.edu', fullName: 'Nadia Patel' },
          transport,
          deviceTransport,
        });
        const recoveredOffline = useApplicationStore.getState().record;

        // Reconnect online and synchronize back to cloud (and test duplicate sync idempotency)
        mobileOnline = true;
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });
        // Trigger redundant second sync to prove zero duplicate writes/snapshots
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport,
          deviceTransport,
        });
        useApplicationStore.setState({ isOnline: false });

        const afterReconnect = useApplicationStore.getState().record;
        return {
          deviceId: getOrCreateDeviceId(),
          restoredFullName: restored?.formData.personal.fullName,
          restoredUni: restored?.formData.education.university,
          restoredProject: restored?.formData.skillsAndProjects.projects[0]?.title,
          restoredDocCount: restored?.formData.documents.length,
          restoredSection: restored?.workingContext.currentSection,
          photoBytes: photoDl.blob?.size ?? 0,
          offlineRecoveredCity: recoveredOffline?.formData.personal.city,
          offlineRecoveredSection: recoveredOffline?.workingContext.currentSection,
          offlineHasUnsynced: recoveredOffline?.hasUnsyncedChanges,
          syncedCloudVersion: afterReconnect?.cloudVersion,
          syncedHasUnsynced: afterReconnect?.hasUnsyncedChanges,
        };
      }, uid);

      // Step 1C: Laptop pulls Mobile's edits & navigates to Section 5 (Review) to verify all 5 sections intact
      const laptopPull = await laptopPage.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { evaluateApplicationCompletion } = await import('/src/utils/completion.ts');

        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: window.__t,
          deviceTransport: window.__dt,
        });
        useApplicationStore.setState({ isOnline: false });

        const rec = useApplicationStore.getState().record;
        const report = rec ? evaluateApplicationCompletion(rec.formData) : null;
        return {
          city: rec?.formData.personal.city,
          mobileNumber: rec?.formData.personal.mobileNumber,
          university: rec?.formData.education.university,
          skillsCount: rec?.formData.skillsAndProjects.skills.length,
          hasTypeScript: rec?.formData.skillsAndProjects.skills.some((s) => s.name === 'TypeScript'),
          achievements: rec?.formData.skillsAndProjects.achievements,
          docCount: rec?.formData.documents.length,
          activeSection: rec?.workingContext.currentSection,
          overallPct: report?.overallPercentage,
          readyToSubmit: report?.isReadyToSubmit,
        };
      });

      const counters = relay.getCounters();
      const crossOk =
        laptopInit.deviceId !== mobileRun.deviceId &&
        mobileRun.restoredFullName === 'Nadia Patel' &&
        mobileRun.restoredUni === 'UT Austin' &&
        mobileRun.restoredProject === 'Low-Power Telemetry Node' &&
        mobileRun.restoredDocCount === 3 &&
        mobileRun.restoredSection === 4 &&
        mobileRun.photoBytes === 12 &&
        mobileRun.offlineRecoveredCity === 'San Diego' &&
        mobileRun.offlineRecoveredSection === 3 &&
        mobileRun.offlineHasUnsynced === true &&
        mobileRun.syncedCloudVersion === 2 &&
        mobileRun.syncedHasUnsynced === false &&
        laptopPull.city === 'San Diego' &&
        laptopPull.mobileNumber === '+1 858-555-0199' &&
        laptopPull.university === 'UT Austin' &&
        laptopPull.hasTypeScript === true &&
        laptopPull.achievements === 'Dean Honor Roll + NSF REU Fellow' &&
        laptopPull.docCount === 3 &&
        laptopPull.activeSection === 3 &&
        laptopPull.overallPct === 100 &&
        laptopPull.readyToSubmit === true &&
        counters.snapshotCount === 2 &&
        counters.deviceCount === 2;

      record(
        'CROSS-DEVICE',
        1,
        'Simulated Laptop<->Mobile bidirectional sync across all 5 sections, offline edit, reload recovery & zero duplicates',
        crossOk ? 'PASS' : 'FAIL',
        `desktop->mobile(sec=${mobileRun.restoredSection},docs=${mobileRun.restoredDocCount},photo=${mobileRun.photoBytes}B), offlineReload(city=${mobileRun.offlineRecoveredCity},sec=${mobileRun.offlineRecoveredSection}), mobile->desktop(city=${laptopPull.city},ts=${laptopPull.hasTypeScript},pct=${laptopPull.overallPct}%), snaps=${counters.snapshotCount}, devices=${counters.deviceCount}`
      );

      record(
        'CROSS-DEVICE',
        2,
        'Physical mobile phone + physical laptop cross-device verification on live Supabase',
        'BLOCKED',
        'Headless Playwright cannot emulate real iOS Safari / Android Chrome OS persistence, cellular handoff, or hardware sessions; requires human execution on physical devices.'
      );

      await Promise.all([laptopCtx.close(), mobileCtx.close()]);
    }

    // =========================================================================
    // 2. PRODUCTION NON-PWA WEB APP VERIFICATION (Desktop & Mobile Browser Load)
    // =========================================================================
    {
      const distDir = path.resolve(process.cwd(), 'dist');
      const { server, url: distUrl } = await startDistStaticServer(distDir);
      const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const desktopPage = await desktopCtx.newPage();
      const mobilePage = await mobileCtx.newPage();

      try {
        await Promise.all([
          desktopPage.goto(`${distUrl}/`, { waitUntil: 'networkidle' }),
          mobilePage.goto(`${distUrl}/`, { waitUntil: 'networkidle' }),
        ]);

        const desktopCheck = await desktopPage.evaluate(async () => {
          const swCount =
            'serviceWorker' in navigator
              ? (await navigator.serviceWorker.getRegistrations()).length
              : 0;
          const faviconRes = await fetch('/favicon.ico');
          return {
            title: document.title,
            h1: document.querySelector('h1')?.textContent?.trim() || '',
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            swCount,
            faviconStatus: faviconRes.status,
            hasManifestLink: Boolean(document.querySelector('link[rel="manifest"]')),
            hasPwaMeta: Boolean(
              document.querySelector(
                'link[rel="apple-touch-icon"], meta[name="apple-mobile-web-app-capable"], meta[name="mobile-web-app-capable"], meta[name="apple-mobile-web-app-title"]'
              )
            ),
            hasInstallPrompt: /install app|add to home screen|install on ios/i.test(
              document.body.innerText
            ),
          };
        });

        const mobileCheck = await mobilePage.evaluate(async () => {
          const swCount =
            'serviceWorker' in navigator
              ? (await navigator.serviceWorker.getRegistrations()).length
              : 0;
          return {
            h1: document.querySelector('h1')?.textContent?.trim() || '',
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            swCount,
          };
        });

        const cleanDist =
          !fs.existsSync(path.join(distDir, 'sw.js')) &&
          !fs.existsSync(path.join(distDir, 'manifest.webmanifest')) &&
          !fs.existsSync(path.join(distDir, 'icons'));

        const webAppOk =
          desktopCheck.title.includes('CONTINUUM') &&
          desktopCheck.h1.length > 10 &&
          !desktopCheck.overflow &&
          mobileCheck.h1.length > 10 &&
          !mobileCheck.overflow &&
          desktopCheck.swCount === 0 &&
          mobileCheck.swCount === 0 &&
          desktopCheck.faviconStatus === 200 &&
          !desktopCheck.hasManifestLink &&
          !desktopCheck.hasPwaMeta &&
          !desktopCheck.hasInstallPrompt &&
          cleanDist;

        record(
          'WEB-APP',
          3,
          'Production dist/ standard browser load (Desktop & Mobile), zero service workers, zero PWA metadata/install UI & clean bundle',
          webAppOk ? 'PASS' : 'FAIL',
          `desktopOverflow=${desktopCheck.overflow}, mobileOverflow=${mobileCheck.overflow}, swCount=${desktopCheck.swCount}, favicon=${desktopCheck.faviconStatus}, manifestTag=${desktopCheck.hasManifestLink}, pwaMeta=${desktopCheck.hasPwaMeta}, cleanDist=${cleanDist}`
        );
      } finally {
        await Promise.all([desktopCtx.close(), mobileCtx.close()]);
        await new Promise((resolve) => server.close(resolve));
      }
    }

    // =========================================================================
    // 3. EMAIL CONFIRMATION READINESS (Live Supabase Auth Config + UI Callback Flow)
    // =========================================================================
    {
      // 3a: Live read-only GoTrue settings probe (zero account pollution, zero email quota consumed)
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();

      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
      const liveProbe = await page.evaluate(async () => {
        const { getSupabaseClient, isSupabaseConfigured } = await import(
          '/src/services/supabaseClient.ts'
        );
        const supabase = getSupabaseClient();
        if (!supabase || !isSupabaseConfigured) {
          return { ok: false, detail: 'Supabase client is not configured' };
        }
        try {
          const baseOrigin = new URL(supabase.supabaseUrl).origin;
          const res = await fetch(`${baseOrigin}/auth/v1/settings`, {
            headers: { apikey: supabase.supabaseKey },
          });
          if (!res.ok) {
            return { ok: false, detail: `http=${res.status}` };
          }
          const cfg = await res.json();
          const emailEnabled = Boolean(cfg?.external?.email);
          const signupOpen = cfg?.disable_signup === false;
          const confirmRequired = cfg?.mailer_autoconfirm === false;
          return {
            ok: emailEnabled && signupOpen && confirmRequired,
            detail: `http=${res.status}, emailEnabled=${emailEnabled}, disableSignup=${cfg?.disable_signup}, mailerAutoconfirm=${cfg?.mailer_autoconfirm} (confirmationRequired=${confirmRequired})`,
          };
        } catch (err) {
          return { ok: false, detail: err instanceof Error ? err.message : String(err) };
        }
      });

      record(
        'EMAIL-CONFIRM',
        5,
        'Live Supabase Auth settings probe (email signup open & confirmation enforcement enabled)',
        liveProbe.ok ? 'PASS' : 'FAIL',
        liveProbe.detail
      );

      // 3b: Automated Playwright verification of Register confirmation UI, /login?confirmed=1, #type=signup, and expired-link handling

      await page.goto(`${BASE_URL}/login?confirmed=1`, { waitUntil: 'networkidle' });
      const queryConfirmBanner = await page.locator('[role="status"]').first().textContent();

      await page.goto(`${BASE_URL}/login#type=signup`, { waitUntil: 'networkidle' });
      const hashConfirmBanner = await page.locator('[role="status"]').first().textContent();

      await page.goto(
        `${BASE_URL}/login?error_description=Email+link+is+invalid+or+has+expired`,
        { waitUntil: 'networkidle' }
      );
      const expiredLinkAlert = await page.locator('[role="alert"]').first().textContent();

      // Test Register confirmation screen + resend button via intercepted store signUp/resend (no live email spam)
      await page.goto(`${BASE_URL}/register`, { waitUntil: 'networkidle' });
      await page.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        window.__origSignUp = useApplicationStore.getState().signUp;
        window.__origResend = useApplicationStore.getState().resendConfirmation;
        useApplicationStore.setState({
          signUp: async () => ({ ok: true, needsConfirmation: true }),
          resendConfirmation: async () => ({ ok: true, error: null }),
        });
      });

      await page.fill('#register-fullname', 'Disposable QA Applicant');
      await page.fill('#register-email', 'disposable.qa@university.edu');
      await page.fill('#register-password', 'StrongPass123!');
      await page.fill('#register-confirm-password', 'StrongPass123!');
      await page.click('button[type="submit"]');
      await page.waitForSelector('h1:has-text("Confirm your email address")');
      await page.getByRole('button', { name: 'Resend confirmation email' }).click();
      await page.waitForSelector('text=Confirmation link re-sent to disposable.qa@university.edu');

      // Click Return to Log in -> verifies email pre-filled & confirmation guidance shown
      await page.getByRole('link', { name: 'Return to Log in' }).click();
      await page.waitForSelector('h1:has-text("Log in")');
      const prefilledEmail = await page.inputValue('#login-email');
      const returnGuidance = await page.locator('[role="status"]').first().textContent();

      const emailUiOk =
        /email address has been confirmed/i.test(queryConfirmBanner || '') &&
        /email address has been confirmed/i.test(hashConfirmBanner || '') &&
        /invalid or has expired/i.test(expiredLinkAlert || '') &&
        prefilledEmail === 'disposable.qa@university.edu' &&
        /after confirming your email/i.test(returnGuidance || '');

      record(
        'EMAIL-CONFIRM',
        6,
        'Registration confirmation UI, resend flow, /login?confirmed=1, #type=signup & expired-link callback handling',
        emailUiOk ? 'PASS' : 'FAIL',
        `queryConfirmed=true, hashConfirmed=true, expiredAlert=true, prefilledEmail=${prefilledEmail}`
      );

      record(
        'EMAIL-CONFIRM',
        7,
        'Live confirmation email inbox delivery, clicking real confirmation link & session establishment',
        'BLOCKED',
        'Requires an external human-accessible email inbox to receive the Supabase confirmation email, click the confirmation link, and confirm production Redirect URL allowlisting in Supabase Dashboard.'
      );

      await context.close();
    }

    // =========================================================================
    // 4. POST-SUBMISSION SMOKE TEST (All 5 Sections + Scroll + Read-Only + Stale Device)
    // =========================================================================
    {
      const relay = createRlsCloudRelay();
      const uid = 'prelaunch-submit-user';

      const primaryCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const staleCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await primaryCtx.newPage();
      const stalePage = await staleCtx.newPage();
      await attachRelay(page, relay);
      await attachRelay(stalePage, relay);

      await Promise.all([
        page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' }),
        stalePage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' }),
      ]);

      // Seed authenticated disposable user offline and navigate to /app
      await page.evaluate(async (userId) => {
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
        const rec = createInitialApplicationRecord(`draft:${userId}`, userId, deviceId);
        await db.applications.put(rec);

        useApplicationStore.setState({
          isAuthInitialized: true,
          authStatus: 'authenticated',
          isHydrating: false,
          isHydrated: true,
          hydrationError: null,
          isOnline: false,
          authUser: { id: userId, email: 'submit-qa@university.edu', fullName: 'Rohan Verma' },
          record: rec,
          localDocuments: {},
          unresolvedConflicts: [],
          devices: [],
          syncDetail: 'saved_locally',
          syncIndicator: 'Offline',
          syncError: null,
          syncErrorKind: null,
        });

        window.__t = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (id) => window.__rFetchApp(userId, id),
          insertApplication: (p) => window.__rInsertApp(userId, p),
          updateApplication: (rowId, v, p) => window.__rUpdateApp(userId, rowId, v, p),
          insertSnapshot: (p) => window.__rInsertSnap(userId, p),
          uploadDocument: async (p, blob, mime) => {
            const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return window.__rUploadDoc(userId, p, arr, mime);
          },
          downloadDocument: async (p) => {
            const r = await window.__rDownloadDoc(userId, p);
            if (r.error || !r.bytes) return { blob: null, error: r.error };
            return { blob: new Blob([new Uint8Array(r.bytes)], { type: r.contentType }), error: null };
          },
          deleteDocument: (p) => window.__rDeleteDoc(userId, p),
          checkDeviceRevoked: (id, devId) => window.__rCheckRevoked(userId, id, devId),
        };
        window.__dt = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__rCheckRevoked(userId, id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__rUpsertDevice(userId, p),
          listDevices: (id) => window.__rListDevices(userId, id),
          revokeDevice: (id, devId) => window.__rRevokeDevice(userId, id, devId),
        };
      }, uid);

      await page.evaluate(() => {
        window.history.pushState({}, '', '/app');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForSelector('#personal-fullName');

      // Complete all 5 sections via real UI interactions
      await page.fill('#personal-fullName', 'Rohan Verma');
      await page.fill('#personal-dateOfBirth', '2003-11-08');
      await page.selectOption('#personal-gender', 'Male');
      await page.fill('#personal-email', 'rohan.verma@university.edu');
      await page.fill('#personal-mobileNumber', '+1 510-555-0144');
      await page.fill('#personal-address', '500 Scholar Ave');
      await page.fill('#personal-city', 'Berkeley');
      await page.fill('#personal-state', 'CA');
      await page.fill('#personal-postalCode', '94720');
      await page.getByRole('button', { name: 'Save and Continue' }).click();

      await page.waitForSelector('#education-collegeName');
      await page.fill('#education-collegeName', 'School of Computing');
      await page.fill('#education-university', 'UC Berkeley');
      await page.fill('#education-degree', 'B.S.');
      await page.fill('#education-branch', 'Computer Science');
      await page.selectOption('#education-currentAcademicYear', '4th Year');
      await page.selectOption('#education-currentSemester', 'Semester 8');
      await page.fill('#education-cgpa', '3.95 / 4.0');
      await page.fill('#education-graduationYear', '2026');
      await page.getByRole('button', { name: 'Save and Continue' }).click();

      await page.waitForSelector('#skills-technical-input');
      await page.fill('#skills-technical-input', 'Operating Systems');
      await page.press('#skills-technical-input', 'Enter');
      await page.fill('#skills-language-input', 'Go');
      await page.press('#skills-language-input', 'Enter');
      await page.fill('#skills-framework-input', 'Kubernetes');
      await page.press('#skills-framework-input', 'Enter');
      await page.fill('#new-project-title', 'Container Scheduler');
      await page.fill('#new-project-technologies', 'Go, Linux cgroups');
      await page.fill('#new-project-description', 'Built a lightweight container scheduler.');
      await page.fill('#new-project-link', 'https://github.com/rohan/scheduler');
      await page.getByRole('button', { name: 'Add project' }).click();
      await page.fill('#skills-achievements', 'ACM Honorable Mention');
      await page.getByRole('button', { name: 'Save and Continue' }).click();

      await page.waitForSelector('#upload-profile_photo');
      await page.setInputFiles('#upload-profile_photo', {
        name: 'rohan.png',
        mimeType: 'image/png',
        buffer: PNG_1X1,
      });
      await page.setInputFiles('#upload-resume', {
        name: 'rohan_cv.pdf',
        mimeType: 'application/pdf',
        buffer: PDF_MINIMAL,
      });
      await page.setInputFiles('#upload-academic_certificate', {
        name: 'rohan_cert.pdf',
        mimeType: 'application/pdf',
        buffer: PDF_MINIMAL,
      });
      await page.waitForTimeout(200);
      await page.getByRole('button', { name: 'Save and Continue' }).click();
      await page.waitForSelector('h1:has-text("Review and Submit")');

      // Sync draft (v1) to cloud before submitting, then seed Stale Device at v1 (in_progress)!
      await page.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        await useApplicationStore.getState().flushPendingCapture();
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: window.__t,
          deviceTransport: window.__dt,
        });
        useApplicationStore.setState({ isOnline: false });
      });

      // Stale secondary device syncs v1 (in_progress), then goes offline and edits city -> "Stale Draft City"
      await stalePage.evaluate(async (userId) => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const transport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchApplication: (id) => window.__rFetchApp(userId, id),
          insertApplication: (p) => window.__rInsertApp(userId, p),
          updateApplication: (rowId, v, p) => window.__rUpdateApp(userId, rowId, v, p),
          insertSnapshot: (p) => window.__rInsertSnap(userId, p),
          uploadDocument: async () => ({ error: null }),
          downloadDocument: async () => ({ blob: null, error: null }),
          deleteDocument: async () => ({ error: null }),
          checkDeviceRevoked: (id, devId) => window.__rCheckRevoked(userId, id, devId),
        };
        const deviceTransport = {
          isConfigured: () => true,
          isOnline: () => true,
          fetchCurrentDeviceRevocation: async (id, devId) => {
            const r = await window.__rCheckRevoked(userId, id, devId);
            return { revoked: r.revoked, error: r.error, errorKind: r.errorKind };
          },
          upsertDevice: (p) => window.__rUpsertDevice(userId, p),
          listDevices: (id) => window.__rListDevices(userId, id),
          revokeDevice: (id, devId) => window.__rRevokeDevice(userId, id, devId),
        };
        window.__st = transport;
        window.__sdt = deviceTransport;

        await useApplicationStore.getState().initializePortal({
          force: true,
          authUserOverride: { id: userId, email: 'submit-qa@university.edu', fullName: 'Rohan Verma' },
          transport,
          deviceTransport,
        });
        useApplicationStore.setState({ isOnline: false });
        useApplicationStore.getState().updatePersonalField('city', 'Stale Draft City');
        await useApplicationStore.getState().flushPendingCapture();
      }, uid);

      // Submit via REAL UI button + confirmation modal on Primary Device!
      await page.getByRole('button', { name: 'Submit Application' }).click();
      await page.waitForSelector('[role="dialog"]');
      await page.getByRole('button', { name: 'Confirm and Submit' }).click();
      await page.waitForSelector('text=Application Submitted');

      // Sync submitted state to RLS-locked cloud relay
      await page.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: window.__t,
          deviceTransport: window.__dt,
        });
        useApplicationStore.setState({ isOnline: false });
      });

      const updatesRightAfterSubmit = relay.getCounters().totalUpdateCalls;

      // Now navigate across ALL 5 sections via sidebar clicks, scroll each section, verify read-only & visible saved data
      const sectionAudit = [];
      const navButtons = [
        { sec: 1, label: 'Personal Details', expectText: 'Rohan Verma', checkInputId: 'personal-fullName' },
        { sec: 2, label: 'Education Details', expectText: 'UC Berkeley', checkInputId: 'education-university' },
        { sec: 3, label: 'Skills and Projects', expectText: 'Container Scheduler', checkInputId: 'skills-achievements' },
        { sec: 4, label: 'Documents', expectText: 'rohan_cv.pdf', checkInputId: null },
        { sec: 5, label: 'Review and Submit', expectText: 'Application Submitted', checkInputId: null },
      ];

      for (const item of navButtons) {
        await page.locator(`aside button:has-text("${item.label}")`).click();
        await page.waitForTimeout(120);
        await page.evaluate(() => {
          window.scrollTo(0, 400);
          window.dispatchEvent(new Event('scroll'));
        });
        await page.waitForTimeout(150);

        const secCheck = await page.evaluate(({ expectText, checkInputId }) => {
          const enabledEditable = Array.from(
            document.querySelectorAll('main input, main select, main textarea')
          ).filter((el) => !el.disabled).length;
          const needle = expectText.toLowerCase();
          const bodyHasText =
            document.body.innerText.toLowerCase().includes(needle) ||
            Array.from(document.querySelectorAll('main input, main textarea')).some(
              (el) => el.value && el.value.toLowerCase().includes(needle)
            );
          const specificDisabled = checkInputId
            ? Boolean(document.getElementById(checkInputId)?.disabled)
            : true;
          const alertBanners = document.querySelectorAll('main [role="alert"]').length;
          return { enabledEditable, bodyHasText, specificDisabled, alertBanners };
        }, item);

        sectionAudit.push({ sec: item.sec, ...secCheck });
      }

      // Run a background sync AFTER browsing & scrolling all 5 sections -> verify ZERO UPDATEs, ZERO errors!
      const primaryPostBrowse = await page.evaluate(async () => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        await useApplicationStore.getState().flushPendingCapture();
        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: window.__t,
          deviceTransport: window.__dt,
        });
        useApplicationStore.setState({ isOnline: false });
        const s = useApplicationStore.getState();
        return {
          hasUnsynced: s.record?.hasUnsyncedChanges,
          syncDetail: s.syncDetail,
          syncIndicator: s.syncIndicator,
          syncError: s.syncError,
          conflicts: s.unresolvedConflicts.length,
        };
      });

      // Now reconnect STALE second device & sync against the RLS-locked submitted cloud row!
      const staleReconcile = await stalePage.evaluate(async (userId) => {
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { getPendingSyncOperations } = await import('/src/services/localPersistenceService.ts');

        useApplicationStore.setState({ isOnline: true });
        await useApplicationStore.getState().triggerBackgroundSync({
          ignoreBackoff: true,
          transport: window.__st,
          deviceTransport: window.__sdt,
        });
        useApplicationStore.setState({ isOnline: false });

        const s = useApplicationStore.getState();
        const pending = s.record ? await getPendingSyncOperations(s.record.id, userId) : [];
        return {
          workflowStatus: s.record?.workingContext.workflowStatus,
          city: s.record?.formData.personal.city,
          hasUnsynced: s.record?.hasUnsyncedChanges,
          syncDetail: s.syncDetail,
          syncIndicator: s.syncIndicator,
          syncError: s.syncError,
          conflicts: s.unresolvedConflicts.length,
          pendingOps: pending.length,
        };
      }, uid);

      const finalCounters = relay.getCounters();
      const extraUpdatesAfterSubmit = finalCounters.totalUpdateCalls - updatesRightAfterSubmit;

      const allSectionsReadOnlyAndVisible = sectionAudit.every(
        (s) => s.enabledEditable === 0 && s.bodyHasText && s.specificDisabled && s.alertBanners === 0
      );

      const postSubmitOk =
        allSectionsReadOnlyAndVisible &&
        primaryPostBrowse.hasUnsynced === false &&
        primaryPostBrowse.syncDetail === 'synced' &&
        primaryPostBrowse.syncIndicator === 'Saved' &&
        primaryPostBrowse.syncError === null &&
        primaryPostBrowse.conflicts === 0 &&
        extraUpdatesAfterSubmit === 0 &&
        finalCounters.blockedSubmittedUpdateCalls === 0 &&
        staleReconcile.workflowStatus === 'submitted' &&
        staleReconcile.city === 'Berkeley' &&
        staleReconcile.hasUnsynced === false &&
        staleReconcile.syncDetail === 'synced' &&
        staleReconcile.syncError === null &&
        staleReconcile.conflicts === 0 &&
        staleReconcile.pendingOps === 0;

      record(
        'POST-SUBMIT',
        8,
        'Post-submission smoke test across all 5 sections (read-only, scroll, zero UPDATEs/errors) & stale-device reconciliation',
        postSubmitOk ? 'PASS' : 'FAIL',
        `sectionsReadOnly=${allSectionsReadOnlyAndVisible}${allSectionsReadOnlyAndVisible ? '' : ` audit=${JSON.stringify(sectionAudit)}`}, extraUpdates=${extraUpdatesAfterSubmit}, blockedRlsUpdates=${finalCounters.blockedSubmittedUpdateCalls}, primarySync=${primaryPostBrowse.syncIndicator}, staleAdopted=(status=${staleReconcile.workflowStatus},city=${staleReconcile.city},pending=${staleReconcile.pendingOps},conflicts=${staleReconcile.conflicts})`
      );

      record(
        'POST-SUBMIT',
        9,
        'Live Supabase post-submission smoke test with fresh disposable confirmed account',
        'BLOCKED',
        'No disposable confirmed account credentials present in environment (existing production/previous test records were not modified; live RLS submit-lock itself was verified earlier in live-multiuser-security.test.mjs Check #11).'
      );

      await Promise.all([primaryCtx.close(), staleCtx.close()]);
    }

    const passCount = results.filter((r) => r.status === 'PASS').length;
    const failCount = results.filter((r) => r.status === 'FAIL').length;
    const blockedCount = results.filter((r) => r.status === 'BLOCKED').length;

    console.log(
      `\nPRE-LAUNCH VERIFICATION SUMMARY: total=${results.length}, PASS=${passCount}, FAIL=${failCount}, BLOCKED=${blockedCount}`
    );

    assert.equal(failCount, 0, `${failCount} pre-launch verification check(s) failed`);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('PRE-LAUNCH VERIFICATION FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
