/**
 * CONTINUUM Live Multi-User Supabase Security Verification Suite
 *
 * Executes actual authenticated Supabase Auth, PostgREST (RLS), Storage, and Dexie
 * cross-user isolation, offline-reload recovery, and sign-out/sign-in restoration tests
 * using two separate email-confirmed test accounts with UNSUBMITTED applications.
 *
 * Required environment variables (use temporary throwaway test accounts only):
 *   TEST_USER_A_EMAIL
 *   TEST_USER_A_PASSWORD
 *   TEST_USER_B_EMAIL
 *   TEST_USER_B_PASSWORD
 *
 * Safety guarantees:
 * - Never uses a service-role key, never disables RLS, and never logs passwords or tokens.
 * - Refuses to modify any account whose existing cloud application has workflow_status='submitted'.
 */

import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const require = createRequire(import.meta.url);

function loadPlaywrightChromium() {
  const candidates = [
    'playwright',
    'playwright-core',
    '/usr/local/share/bun-global/node_modules/playwright-core',
  ];
  for (const modPath of candidates) {
    try {
      const mod = require(modPath);
      if (mod?.chromium) return mod.chromium;
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    'Playwright is not installed. Run `npx playwright install chromium` or install `playwright-core`.'
  );
}

// Secure local test input mechanism #1: optionally load gitignored `.env.live-test`
// without ever printing or committing credentials.
const localEnvPath = path.resolve(process.cwd(), '.env.live-test');
if (fs.existsSync(localEnvPath)) {
  const lines = fs.readFileSync(localEnvPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env) && val) {
      process.env[key] = val;
    }
  }
}

function promptLine(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    if (!hidden) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer.trim());
      });
      return;
    }

    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        stdin.setRawMode(Boolean(wasRaw));
        process.stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function resolveTestAccounts() {
  let emailA = (process.env.TEST_USER_A_EMAIL || '').trim().toLowerCase();
  let passwordA = process.env.TEST_USER_A_PASSWORD || '';
  let emailB = (process.env.TEST_USER_B_EMAIL || '').trim().toLowerCase();
  let passwordB = process.env.TEST_USER_B_PASSWORD || '';

  // Secure local test input mechanism #2: interactive masked terminal prompts when running locally
  if ((!emailA || !passwordA || !emailB || !passwordB) && process.stdin.isTTY && process.stdout.isTTY) {
    console.log(
      'Enter two fresh email-confirmed unsubmitted test accounts (passwords are hidden and never logged):'
    );
    if (!emailA) emailA = (await promptLine('  User A email: ')).toLowerCase();
    if (!passwordA) passwordA = await promptLine('  User A password: ', { hidden: true });
    if (!emailB) emailB = (await promptLine('  User B email: ')).toLowerCase();
    if (!passwordB) passwordB = await promptLine('  User B password: ', { hidden: true });
  }

  if (!emailA || !passwordA || !emailB || !passwordB) {
    console.error(
      'BLOCKED: Provide two fresh unsubmitted test accounts via TEST_USER_A_EMAIL, TEST_USER_A_PASSWORD, TEST_USER_B_EMAIL, TEST_USER_B_PASSWORD (local env vars, interactive terminal prompt, or temporary gitignored .env.live-test).'
    );
    process.exit(2);
  }

  if (emailA === emailB) {
    console.error('TEST_USER_A_EMAIL and TEST_USER_B_EMAIL must be two distinct email accounts.');
    process.exit(2);
  }

  return {
    userA: { email: emailA, password: passwordA },
    userB: { email: emailB, password: passwordB },
  };
}

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';

async function main() {
  const { userA: USER_A, userB: USER_B } = await resolveTestAccounts();
  const chromium = loadPlaywrightChromium();
  const browser = await chromium.launch({ headless: true });
  const results = [];
  const pageErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('h1', { timeout: 15_000 });

    const runTag = `live_${Date.now()}`;

    // =========================================================================
    // PHASE 1: User A sign-in & save -> Logout -> User B sign-in & isolation ->
    //          User B vs User A live RLS/UPDATE/Snapshot/Storage checks ->
    //          User B online save -> User B offline edit (before real page.reload)
    // =========================================================================
    const phase1 = await page.evaluate(
      async ({ userA, userB, runTag }) => {
        const { db } = await import('/src/database/db.ts');
        await db.open();
        const { getSupabaseClient } = await import('/src/services/supabaseClient.ts');
        const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
        const { getPendingSyncOperations } = await import('/src/services/localPersistenceService.ts');
        const { stateCaptureService } = await import('/src/services/stateCaptureService.ts');

        const supabase = getSupabaseClient();
        if (!supabase) throw new Error('Supabase client is not configured.');
        if (!supabase.supabaseUrl?.startsWith('https://')) {
          throw new Error('Supabase client is not targeting a live HTTPS Supabase project.');
        }

        const checks = [];
        const recordCheck = (id, name, status, detail) => {
          checks.push({ id, name, status, detail });
        };

        const pngBytes = new Uint8Array([
          137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8,
          6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5,
          0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
        ]);

        // Start from a completely clean browser IndexedDB
        stateCaptureService.cancelAll();
        await db.applications.clear();
        await db.documents.clear();
        await db.syncQueue.clear();
        await db.userSyncQueue.clear();
        await db.snapshots.clear();
        await db.conflicts.clear();
        await db.devices.clear();
        await db.userDevices.clear();
        await db.documentCleanupQueue.clear();

        // -----------------------------------------------------------------
        // 1. User A live sign-in + unsubmitted safety check
        // -----------------------------------------------------------------
        const signInA = await useApplicationStore.getState().signIn(userA.email, userA.password);
        if (!signInA.ok) {
          recordCheck(1, 'User A live sign-in', 'FAIL', signInA.error || 'Sign in failed');
          return { aborted: true, checks };
        }
        const userAId = useApplicationStore.getState().authUser?.id;
        if (!userAId) {
          recordCheck(1, 'User A live sign-in', 'FAIL', 'Missing authenticated userA UUID');
          return { aborted: true, checks };
        }

        const { data: existingA } = await supabase
          .from('student_applications')
          .select('id, user_id, version, workflow_status, state_payload')
          .eq('user_id', userAId)
          .maybeSingle();

        const userAIsSubmitted = existingA?.workflow_status === 'submitted';

        recordCheck(
          1,
          'User A live sign-in',
          'PASS',
          `authenticated userId=${userAId.slice(0, 8)}..., existingStatus=${existingA?.workflow_status ?? 'none'}`
        );

        // -----------------------------------------------------------------
        // 2. User A saves application, snapshot, device & private document
        //    (Strictly BLOCKED / read-only if User A already has workflow_status="submitted")
        // -----------------------------------------------------------------
        let userAName = existingA?.state_payload?.formData?.personal?.fullName || '';
        let userACollege = existingA?.state_payload?.formData?.education?.collegeName || '';
        let userAAppRow = existingA ?? null;
        let userAStoragePath =
          existingA?.state_payload?.formData?.documents?.find((d) => Boolean(d?.storagePath))
            ?.storagePath || null;

        if (userAIsSubmitted) {
          recordCheck(
            2,
            'User A saves application, snapshot, device & private document to live Supabase',
            'BLOCKED',
            'Skipped writes to preserve User A existing workflow_status="submitted" application (provide a fresh unsubmitted User A account to test User A writes).'
          );
        } else {
          userAName = `Live User A ${runTag}`;
          userACollege = `Alpha Institute ${runTag}`;
          useApplicationStore.getState().updatePersonalField('fullName', userAName);
          useApplicationStore.getState().updateEducationField('collegeName', userACollege);
          await useApplicationStore.getState().attachDocument(
            'profile_photo',
            new File([pngBytes], `userA_${runTag}.png`, { type: 'image/png' })
          );
          await useApplicationStore.getState().flushPendingCapture();
          await useApplicationStore.getState().triggerBackgroundSync({ ignoreBackoff: true });

          const stateAfterASync = useApplicationStore.getState();
          const { data: fetchedAAppRow, error: userAAppErr } = await supabase
            .from('student_applications')
            .select('id, user_id, version, workflow_status, state_payload')
            .eq('user_id', userAId)
            .maybeSingle();
          const { data: userASnaps } = await supabase
            .from('application_snapshots')
            .select('id, application_id, user_id, version')
            .eq('user_id', userAId);
          const { data: userADevices } = await supabase
            .from('user_devices')
            .select('device_id, user_id')
            .eq('user_id', userAId);

          userAAppRow = fetchedAAppRow ?? null;
          const userADocMeta = stateAfterASync.record?.formData.documents.find(
            (d) => d.category === 'profile_photo'
          );
          userAStoragePath = userADocMeta?.storagePath || null;

          const step2Pass =
            !userAAppErr &&
            userAAppRow?.user_id === userAId &&
            userAAppRow?.state_payload?.formData?.personal?.fullName === userAName &&
            Array.isArray(userASnaps) &&
            userASnaps.length >= 1 &&
            Array.isArray(userADevices) &&
            userADevices.length >= 1 &&
            Boolean(userAStoragePath && userAStoragePath.startsWith(`${userAId}/`));

          recordCheck(
            2,
            'User A saves application, snapshot, device & private document to live Supabase',
            step2Pass ? 'PASS' : 'FAIL',
            `syncDetail=${stateAfterASync.syncDetail}, appVersion=${userAAppRow?.version}, snaps=${userASnaps?.length ?? 0}, devices=${userADevices?.length ?? 0}, storagePrefixOk=${Boolean(userAStoragePath?.startsWith(`${userAId}/`))}`
          );
        }

        // -----------------------------------------------------------------
        // 7a. User A logout clears all in-memory state on the same browser
        // -----------------------------------------------------------------
        await useApplicationStore.getState().signOut();
        const postLogoutA = useApplicationStore.getState();
        const { data: sessionAfterLogoutA } = await supabase.auth.getSession();
        const logoutAClean =
          postLogoutA.authUser === null &&
          postLogoutA.record === null &&
          Object.keys(postLogoutA.localDocuments).length === 0 &&
          postLogoutA.devices.length === 0 &&
          sessionAfterLogoutA.session === null;

        // -----------------------------------------------------------------
        // 3 & 4. User B live sign-in on SAME browser -> isolated workspace
        // -----------------------------------------------------------------
        const signInB = await useApplicationStore.getState().signIn(userB.email, userB.password);
        if (!signInB.ok) {
          recordCheck(3, 'User B live sign-in', 'FAIL', signInB.error || 'Sign in failed');
          return { aborted: true, checks };
        }
        const stateBInitial = useApplicationStore.getState();
        const userBId = stateBInitial.authUser?.id;
        const distinctAccounts = Boolean(userBId && userBId !== userAId);

        const { data: existingB } = userBId
          ? await supabase
              .from('student_applications')
              .select('id, workflow_status')
              .eq('user_id', userBId)
              .maybeSingle()
          : { data: null };

        if (existingB?.workflow_status === 'submitted') {
          await useApplicationStore.getState().signOut();
          recordCheck(
            3,
            'User B live sign-in (distinct unsubmitted account)',
            'BLOCKED',
            'User B already has workflow_status="submitted". Provide a fresh unsubmitted account to avoid touching submitted data.'
          );
          return { aborted: true, checks };
        }

        recordCheck(
          3,
          'User B live sign-in (distinct unsubmitted account)',
          distinctAccounts ? 'PASS' : 'FAIL',
          `authenticated userId=${userBId?.slice(0, 8)}..., distinctFromA=${distinctAccounts}, existingStatus=${existingB?.workflow_status ?? 'none'}`
        );

        const userBSeesNoUserAData =
          stateBInitial.record?.userId === userBId &&
          stateBInitial.record?.id === `draft:${userBId}` &&
          stateBInitial.record?.formData.personal.fullName !== userAName &&
          stateBInitial.record?.formData.education.collegeName !== userACollege &&
          !stateBInitial.record?.formData.documents.some(
            (d) => d.storagePath === userAStoragePath
          ) &&
          !Object.values(stateBInitial.localDocuments).some(
            (d) => d.applicationId === `draft:${userAId}`
          );

        const userBIsEmpty =
          stateBInitial.record?.formData.personal.fullName === '' &&
          stateBInitial.record?.formData.education.collegeName === '' &&
          stateBInitial.record?.formData.documents.length === 0;

        recordCheck(
          4,
          'User B receives isolated workspace (zero User A leakage)',
          userBSeesNoUserAData ? 'PASS' : 'FAIL',
          `recordId=${stateBInitial.record?.id}, isBrandNewEmpty=${userBIsEmpty}, leakedUserAFields=${!userBSeesNoUserAData}`
        );

        // -----------------------------------------------------------------
        // 5. User B blocked by live RLS, UPDATE guard, composite FK & Storage vs User A
        // -----------------------------------------------------------------
        const { data: bReadAApp } = await supabase
          .from('student_applications')
          .select('id, user_id')
          .eq('user_id', userAId);
        const { data: bReadAAppById } = userAAppRow?.id
          ? await supabase
              .from('student_applications')
              .select('id, user_id')
              .eq('id', userAAppRow.id)
          : { data: [] };
        const { data: bUpdateAApp } = userAAppRow?.id
          ? await supabase
              .from('student_applications')
              .update({ device_id: 'attacker_probe_update' })
              .eq('id', userAAppRow.id)
              .select('id')
          : { data: [] };
        const { data: bDeleteAApp } = userAAppRow?.id
          ? await supabase
              .from('student_applications')
              .delete()
              .eq('id', userAAppRow.id)
              .select('id')
          : { data: [] };
        const { data: bReadASnaps } = await supabase
          .from('application_snapshots')
          .select('id, user_id')
          .eq('user_id', userAId);
        const { data: bReadADevices } = await supabase
          .from('user_devices')
          .select('device_id, user_id')
          .eq('user_id', userAId);

        const { error: bInjectSnapErr } = userAAppRow?.id
          ? await supabase.from('application_snapshots').insert({
              user_id: userBId,
              application_id: userAAppRow.id,
              version: 9999,
              device_id: 'attacker_probe',
              state_payload: {},
            })
          : { error: { message: 'skipped' } };

        const { data: bDownloadA, error: bDownloadAErr } = userAStoragePath
          ? await supabase.storage.from('application-documents').download(userAStoragePath)
          : { data: null, error: { message: 'missing path' } };
        const { data: bListA } = await supabase.storage
          .from('application-documents')
          .list(`${userAId}/profile_photo`, { limit: 10 });

        const step5Pass =
          (bReadAApp?.length ?? 0) === 0 &&
          (bReadAAppById?.length ?? 0) === 0 &&
          (bUpdateAApp?.length ?? 0) === 0 &&
          (bDeleteAApp?.length ?? 0) === 0 &&
          (bReadASnaps?.length ?? 0) === 0 &&
          (bReadADevices?.length ?? 0) === 0 &&
          Boolean(bInjectSnapErr) &&
          !bDownloadA &&
          Boolean(bDownloadAErr) &&
          (bListA?.length ?? 0) === 0;

        recordCheck(
          5,
          'User B blocked by live RLS & Storage from reading, modifying, deleting, or injecting into User A',
          step5Pass ? 'PASS' : 'FAIL',
          `appRows=${bReadAApp?.length ?? 0}, appById=${bReadAAppById?.length ?? 0}, updateRows=${bUpdateAApp?.length ?? 0}, deleteRows=${bDeleteAApp?.length ?? 0}, snaps=${bReadASnaps?.length ?? 0}, devices=${bReadADevices?.length ?? 0}, snapInjectBlocked=${Boolean(bInjectSnapErr)}, docDownloadBlocked=${Boolean(bDownloadAErr && !bDownloadA)}, listCount=${bListA?.length ?? 0}`
        );

        // -----------------------------------------------------------------
        // User B saves initial application + document online, then makes an
        // OFFLINE edit before a real browser page.reload()
        // -----------------------------------------------------------------
        const userBName = `Live User B ${runTag}`;
        const userBOnlineCity = `OnlineCity_${runTag}`;
        const userBOfflineReloadCity = `OfflineReloadCity_${runTag}`;
        useApplicationStore.getState().updatePersonalField('fullName', userBName);
        useApplicationStore.getState().updatePersonalField('city', userBOnlineCity);
        await useApplicationStore.getState().attachDocument(
          'profile_photo',
          new File([pngBytes], `userB_${runTag}.png`, { type: 'image/png' })
        );
        await useApplicationStore.getState().flushPendingCapture();
        await useApplicationStore.getState().triggerBackgroundSync({ ignoreBackoff: true });

        const stateAfterBSync = useApplicationStore.getState();
        const { data: userBAppRow } = await supabase
          .from('student_applications')
          .select('id, version')
          .eq('user_id', userBId)
          .maybeSingle();
        const { data: userBSnaps } = await supabase
          .from('application_snapshots')
          .select('id, application_id, user_id, version')
          .eq('user_id', userBId);
        const { data: userBDevices } = await supabase
          .from('user_devices')
          .select('device_id, user_id')
          .eq('user_id', userBId);
        const userBDocMeta = stateAfterBSync.record?.formData.documents.find(
          (d) => d.category === 'profile_photo'
        );
        const userBStoragePath = userBDocMeta?.storagePath || null;

        // Go offline and edit `city` -> flush to IndexedDB + outbox -> keep signed in for real page.reload()
        useApplicationStore.getState().setOnlineStatus(false);
        useApplicationStore.getState().updatePersonalField('city', userBOfflineReloadCity);
        await useApplicationStore.getState().flushPendingCapture();
        const userBPendingBeforeReload = await getPendingSyncOperations(`draft:${userBId}`, userBId);

        return {
          aborted: false,
          checks,
          userAId,
          userAIsSubmitted,
          userAAppId: userAAppRow?.id ?? null,
          userAName,
          userACollege,
          userAStoragePath,
          userBId,
          userBAppId: userBAppRow?.id ?? null,
          userBOnlineVersion: userBAppRow?.version ?? 0,
          userBSnapsCount: userBSnaps?.length ?? 0,
          userBDevicesCount: userBDevices?.length ?? 0,
          userBName,
          userBOfflineReloadCity,
          userBStoragePath,
          userBPendingBeforeReloadCount: userBPendingBeforeReload.length,
          logoutAClean,
          userBSeesNoUserAData,
          bBlockedFromA: Boolean(bDownloadAErr && !bDownloadA),
          bListACount: bListA?.length ?? 0,
        };
      },
      { userA: USER_A, userB: USER_B, runTag }
    );

    results.push(...phase1.checks);

    if (!phase1.aborted) {
      // =======================================================================
      // PHASE 2: Real browser page.reload() after User B's offline edit ->
      //          Reconnect online -> verify latest offline edit is preserved
      //          both locally and in live Supabase -> test account switch +
      //          reverse RLS/UPDATE/Snapshot/Storage checks + sign-out/sign-in
      //          restoration for BOTH User A and User B
      // =======================================================================
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('h1', { timeout: 15_000 });
      // Allow boot-time initializePortal + restoreLatestApplicationState + cloud sync to settle
      await page.waitForFunction(
        async () => {
          const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
          const s = useApplicationStore.getState();
          return s.isAuthInitialized && !s.isHydrating && s.syncStatus !== 'syncing';
        },
        null,
        { timeout: 15_000 }
      );

      const phase2 = await page.evaluate(
        async ({ userA, userB, p1, runTag, verifySubmitLock }) => {
          const { getSupabaseClient } = await import('/src/services/supabaseClient.ts');
          const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
          const { getPendingSyncOperations } = await import(
            '/src/services/localPersistenceService.ts'
          );

          const supabase = getSupabaseClient();
          const checks = [];
          const recordCheck = (id, name, status, detail) => {
            checks.push({ id, name, status, detail });
          };

          // Ensure any queued sync completes after reload/reconnect
          await useApplicationStore.getState().triggerBackgroundSync({ ignoreBackoff: true });

          const stateBAfterReload = useApplicationStore.getState();
          const { data: userBCloudAfterReload } = await supabase
            .from('student_applications')
            .select('user_id, version, state_payload')
            .eq('user_id', p1.userBId)
            .maybeSingle();
          const userBPendingAfterReload = await getPendingSyncOperations(
            `draft:${p1.userBId}`,
            p1.userBId
          );

          const reloadPreservedLocally =
            stateBAfterReload.record?.formData.personal.city === p1.userBOfflineReloadCity;
          const reloadSyncedToCloud =
            userBCloudAfterReload?.state_payload?.formData?.personal?.city ===
              p1.userBOfflineReloadCity &&
            (userBCloudAfterReload?.version ?? 0) > p1.userBOnlineVersion;

          // Now also test offline edit across same-browser account switching:
          // User B edits offline -> signs out -> User A signs in & syncs -> User B signs back in
          const userBOfflineSwitchCity = `OfflineSwitchCity_${runTag}`;
          useApplicationStore.getState().setOnlineStatus(false);
          useApplicationStore.getState().updatePersonalField('city', userBOfflineSwitchCity);
          await useApplicationStore.getState().flushPendingCapture();
          const userBPendingBeforeSwitch = await getPendingSyncOperations(
            `draft:${p1.userBId}`,
            p1.userBId
          );

          await useApplicationStore.getState().signOut();
          useApplicationStore.getState().setOnlineStatus(true);

          // -----------------------------------------------------------------
          // 6. Re-sign-in as User A -> reverse RLS/UPDATE/Snapshot/Storage vs User B
          // -----------------------------------------------------------------
          const reSignInA = await useApplicationStore.getState().signIn(userA.email, userA.password);
          const stateARestored = useApplicationStore.getState();

          // Sync as User A only when User A is unsubmitted -> must NOT touch User B's pending outbox
          if (!p1.userAIsSubmitted) {
            await useApplicationStore.getState().triggerBackgroundSync({ ignoreBackoff: true });
          }
          const userBPendingAfterASync = await getPendingSyncOperations(
            `draft:${p1.userBId}`,
            p1.userBId
          );

          const { data: aReadBApp } = await supabase
            .from('student_applications')
            .select('id, user_id')
            .eq('user_id', p1.userBId);
          const { data: aReadBAppById } = p1.userBAppId
            ? await supabase
                .from('student_applications')
                .select('id, user_id')
                .eq('id', p1.userBAppId)
            : { data: [] };
          const { data: aUpdateBApp } = p1.userBAppId
            ? await supabase
                .from('student_applications')
                .update({ device_id: 'attacker_probe_update_a' })
                .eq('id', p1.userBAppId)
                .select('id')
            : { data: [] };
          const { data: aDeleteBApp } = p1.userBAppId
            ? await supabase
                .from('student_applications')
                .delete()
                .eq('id', p1.userBAppId)
                .select('id')
            : { data: [] };
          const { data: aReadBSnaps } = await supabase
            .from('application_snapshots')
            .select('id, user_id')
            .eq('user_id', p1.userBId);
          const { data: aReadBDevices } = await supabase
            .from('user_devices')
            .select('device_id, user_id')
            .eq('user_id', p1.userBId);
          const { error: aInjectSnapBErr } = p1.userBAppId
            ? await supabase.from('application_snapshots').insert({
                user_id: p1.userAId,
                application_id: p1.userBAppId,
                version: 9998,
                device_id: 'attacker_probe_a',
                state_payload: {},
              })
            : { error: { message: 'skipped' } };

          const { data: aDownloadB, error: aDownloadBErr } = p1.userBStoragePath
            ? await supabase.storage.from('application-documents').download(p1.userBStoragePath)
            : { data: null, error: { message: 'missing path' } };
          const { data: aListB } = await supabase.storage
            .from('application-documents')
            .list(`${p1.userBId}/profile_photo`, { limit: 10 });
          const { data: aDownloadOwn, error: aDownloadOwnErr } = p1.userAStoragePath
            ? await supabase.storage.from('application-documents').download(p1.userAStoragePath)
            : { data: null, error: { message: 'missing path' } };

          const step6Pass =
            (aReadBApp?.length ?? 0) === 0 &&
            (aReadBAppById?.length ?? 0) === 0 &&
            (aUpdateBApp?.length ?? 0) === 0 &&
            (aDeleteBApp?.length ?? 0) === 0 &&
            (aReadBSnaps?.length ?? 0) === 0 &&
            (aReadBDevices?.length ?? 0) === 0 &&
            Boolean(aInjectSnapBErr) &&
            !aDownloadB &&
            Boolean(aDownloadBErr) &&
            (aListB?.length ?? 0) === 0;

          recordCheck(
            6,
            'User A blocked by live RLS & Storage from reading, modifying, deleting, or injecting into User B',
            step6Pass ? 'PASS' : 'FAIL',
            `appRows=${aReadBApp?.length ?? 0}, appById=${aReadBAppById?.length ?? 0}, updateRows=${aUpdateBApp?.length ?? 0}, deleteRows=${aDeleteBApp?.length ?? 0}, snaps=${aReadBSnaps?.length ?? 0}, devices=${aReadBDevices?.length ?? 0}, snapInjectBlocked=${Boolean(aInjectSnapBErr)}, docDownloadBlocked=${Boolean(aDownloadBErr && !aDownloadB)}, listCount=${aListB?.length ?? 0}`
          );

          // -----------------------------------------------------------------
          // 7. Same-browser account switching clears memory & prevents leakage
          // -----------------------------------------------------------------
          const step7Pass =
            p1.logoutAClean &&
            p1.userBSeesNoUserAData &&
            reSignInA.ok &&
            stateARestored.record?.userId === p1.userAId &&
            stateARestored.record?.formData.personal.fullName === p1.userAName &&
            stateARestored.record?.formData.personal.city !== p1.userBOfflineReloadCity &&
            stateARestored.record?.formData.personal.city !== userBOfflineSwitchCity;

          recordCheck(
            7,
            'Same-browser account switching clears memory and prevents stale data exposure',
            step7Pass ? 'PASS' : 'FAIL',
            `logoutAClean=${p1.logoutAClean}, restoredANameMatch=${stateARestored.record?.formData.personal.fullName === p1.userAName}, noUserBLeak=${stateARestored.record?.formData.personal.city !== userBOfflineSwitchCity}`
          );

          // -----------------------------------------------------------------
          // 8. Offline edit + page reload + reconnect + outbox isolation sync
          // -----------------------------------------------------------------
          await useApplicationStore.getState().signOut();
          const reSignInB = await useApplicationStore.getState().signIn(userB.email, userB.password);
          await useApplicationStore.getState().triggerBackgroundSync({ ignoreBackoff: true });

          const stateBAfterSwitch = useApplicationStore.getState();
          const { data: userBCloudAfterSwitchSync } = await supabase
            .from('student_applications')
            .select('user_id, version, state_payload')
            .eq('user_id', p1.userBId)
            .maybeSingle();
          const userBPendingAfterBSync = await getPendingSyncOperations(
            `draft:${p1.userBId}`,
            p1.userBId
          );

          const { data: bDownloadOwn, error: bDownloadOwnErr } = p1.userBStoragePath
            ? await supabase.storage.from('application-documents').download(p1.userBStoragePath)
            : { data: null, error: { message: 'missing path' } };

          const step8Pass =
            p1.userBPendingBeforeReloadCount === 1 &&
            reloadPreservedLocally &&
            reloadSyncedToCloud &&
            userBPendingAfterReload.length === 0 &&
            reSignInB.ok &&
            userBPendingBeforeSwitch.length === 1 &&
            userBPendingAfterASync.length === 1 &&
            userBPendingAfterBSync.length === 0 &&
            stateBAfterSwitch.record?.formData.personal.city === userBOfflineSwitchCity &&
            userBCloudAfterSwitchSync?.user_id === p1.userBId &&
            userBCloudAfterSwitchSync?.state_payload?.formData?.personal?.city ===
              userBOfflineSwitchCity;

          recordCheck(
            8,
            'Offline edit survives page reload, reconnects & outbox syncs strictly to owning user',
            step8Pass ? 'PASS' : 'FAIL',
            `bSnaps=${p1.userBSnapsCount}, bDevices=${p1.userBDevicesCount}, reloadLocalOk=${reloadPreservedLocally}, reloadCloudOk=${reloadSyncedToCloud}, reloadVersion=${p1.userBOnlineVersion}->${userBCloudAfterReload?.version}, bQueuedBeforeSwitch=${userBPendingBeforeSwitch.length}, bStillQueuedAfterASync=${userBPendingAfterASync.length}, bQueuedAfterBSync=${userBPendingAfterBSync.length}, bFinalCloudCityMatch=${userBCloudAfterSwitchSync?.state_payload?.formData?.personal?.city === userBOfflineSwitchCity}`
          );

          // -----------------------------------------------------------------
          // 9. Sign-out/sign-in restoration verified for BOTH User A and User B
          // -----------------------------------------------------------------
          const userARestoredOk =
            reSignInA.ok &&
            stateARestored.record?.formData.personal.fullName === p1.userAName &&
            stateARestored.record?.formData.education.collegeName === p1.userACollege;
          const userBRestoredOk =
            reSignInB.ok &&
            stateBAfterSwitch.record?.formData.personal.fullName === p1.userBName &&
            stateBAfterSwitch.record?.formData.personal.city === userBOfflineSwitchCity;

          recordCheck(
            9,
            'Sign-out and sign-in restores only the owning application for both User A and User B',
            userARestoredOk && userBRestoredOk ? 'PASS' : 'FAIL',
            `userARestoredOk=${userARestoredOk}, userBRestoredOk=${userBRestoredOk}`
          );

          // -----------------------------------------------------------------
          // 10. Private Storage ownership restrictions for both accounts
          // -----------------------------------------------------------------
          const aOwnCheckOk = p1.userAStoragePath
            ? Boolean(aDownloadOwn && !aDownloadOwnErr) && p1.bBlockedFromA
            : p1.bListACount === 0;
          const step10Pass =
            aOwnCheckOk &&
            !aDownloadB &&
            Boolean(aDownloadBErr) &&
            (aListB?.length ?? 0) === 0 &&
            Boolean(bDownloadOwn && !bDownloadOwnErr);

          recordCheck(
            10,
            'Private Storage document access restricted strictly to authenticated owner',
            step10Pass ? 'PASS' : 'FAIL',
            `aHasDoc=${Boolean(p1.userAStoragePath)}, aOwnOk=${p1.userAStoragePath ? Boolean(aDownloadOwn && !aDownloadOwnErr) : 'n/a'}, bOwnOk=${Boolean(bDownloadOwn && !bDownloadOwnErr)}, bBlockedFromA=${p1.userAStoragePath ? p1.bBlockedFromA : `listCount=${p1.bListACount}`}, aBlockedFromB=${Boolean(aDownloadBErr && !aDownloadB)}, aListBCount=${aListB?.length ?? 0}`
          );

          // -----------------------------------------------------------------
          // 11. Live Submitted-Application RLS Lock (opt-in via TEST_VERIFY_SUBMIT_LOCK=true
          //     on a throwaway unsubmitted User B account so reusable/production accounts
          //     are never permanently submitted without explicit opt-in)
          // -----------------------------------------------------------------
          if (verifySubmitLock && p1.userBAppId) {
            const submitAt = new Date().toISOString();
            const { data: bSubmitRows, error: bSubmitErr } = await supabase
              .from('student_applications')
              .update({
                workflow_status: 'submitted',
                submitted_at: submitAt,
              })
              .eq('id', p1.userBAppId)
              .select('id, workflow_status');

            const { data: bEditSubmittedRows } = await supabase
              .from('student_applications')
              .update({ device_id: 'tampered_after_submit' })
              .eq('id', p1.userBAppId)
              .select('id');

            const { data: bRevertSubmittedRows } = await supabase
              .from('student_applications')
              .update({ workflow_status: 'in_progress' })
              .eq('id', p1.userBAppId)
              .select('id');

            const { data: bDeleteSubmittedRows } = await supabase
              .from('student_applications')
              .delete()
              .eq('id', p1.userBAppId)
              .select('id');

            // Verify User A also cannot update or delete User B's submitted application
            await useApplicationStore.getState().signOut();
            await useApplicationStore.getState().signIn(userA.email, userA.password);
            const { data: aUpdateBSubmitted } = await supabase
              .from('student_applications')
              .update({ device_id: 'attacker_a_submitted' })
              .eq('id', p1.userBAppId)
              .select('id');
            const { data: aDeleteBSubmitted } = await supabase
              .from('student_applications')
              .delete()
              .eq('id', p1.userBAppId)
              .select('id');

            const step11Pass =
              !bSubmitErr &&
              bSubmitRows?.length === 1 &&
              bSubmitRows[0].workflow_status === 'submitted' &&
              (bEditSubmittedRows?.length ?? 0) === 0 &&
              (bRevertSubmittedRows?.length ?? 0) === 0 &&
              (bDeleteSubmittedRows?.length ?? 0) === 0 &&
              (aUpdateBSubmitted?.length ?? 0) === 0 &&
              (aDeleteBSubmitted?.length ?? 0) === 0;

            recordCheck(
              11,
              'Submitted-application RLS blocks owner & cross-user UPDATE/DELETE while allowing submission',
              step11Pass ? 'PASS' : 'FAIL',
              `submittedOk=${!bSubmitErr && bSubmitRows?.[0]?.workflow_status === 'submitted'}, ownerEditBlocked=${(bEditSubmittedRows?.length ?? 0) === 0}, ownerRevertBlocked=${(bRevertSubmittedRows?.length ?? 0) === 0}, ownerDeleteBlocked=${(bDeleteSubmittedRows?.length ?? 0) === 0}, otherUserBlocked=${(aUpdateBSubmitted?.length ?? 0) === 0 && (aDeleteBSubmitted?.length ?? 0) === 0}`
            );
          }

          await useApplicationStore.getState().signOut();
          return { checks };
        },
        {
          userA: USER_A,
          userB: USER_B,
          p1: phase1,
          runTag,
          verifySubmitLock: process.env.TEST_VERIFY_SUBMIT_LOCK === 'true',
        }
      );

      results.push(...phase2.checks);
    }

    for (const r of results) {
      console.log(`[${r.status}] #${r.id} ${r.name} — ${r.detail}`);
    }

    const failedOrBlocked = results.filter((r) => r.status !== 'PASS');
    assert.equal(pageErrors.length, 0, `Page errors occurred: ${pageErrors.join('; ')}`);
    assert.equal(
      failedOrBlocked.length,
      0,
      `${failedOrBlocked.length} live multi-user check(s) did not pass`
    );
    console.log(`\nALL ${results.length} LIVE MULTI-USER SECURITY CHECKS PASSED.`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(
    'LIVE MULTI-USER VERIFICATION FAILED:',
    err instanceof Error ? err.message : 'Unexpected error'
  );
  process.exit(1);
});
