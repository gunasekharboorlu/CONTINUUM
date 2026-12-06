/**
 * CONTINUUM Comprehensive Production Audit Automated Suite
 *
 * Verifies end-to-end application workflow, field validation, XSS/URL sanitization,
 * strict document file validation, IndexedDB corruption normalization & QuotaExceededError
 * resilience, multi-tab & browser history navigation, responsive layouts across
 * Mobile (390x844), Tablet (768x1024), and Desktop (1440x900), keyboard Escape modals,
 * clean non-PWA browser configuration (no service worker or web manifest), and zero page
 * errors or unhandled promise rejections.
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

async function seedMockAuthenticatedSession(page, userId = 'audit-user-001', email = 'audit@university.edu') {
  await page.evaluate(
    async ({ uid, mail }) => {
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
        authUser: { id: uid, email: mail, fullName: 'Audit Student' },
        record,
        localDocuments: {},
        unresolvedConflicts: [],
        devices: [
          {
            deviceId,
            userId: uid,
            deviceName: 'Chrome on Linux',
            browser: 'Chrome',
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
    { uid: userId, mail: email }
  );
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const results = [];
  const pageErrors = [];
  const unhandledRejections = [];

  const recordResult = (name, ok, detail) => {
    results.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name} — ${detail}`);
  };

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();

    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.addInitScript(() => {
      window.__unhandledRejections = [];
      window.addEventListener('unhandledrejection', (ev) => {
        window.__unhandledRejections.push(String(ev.reason));
      });
    });

    // -----------------------------------------------------------------------
    // 1. Standard Browser Web App Check (No Service Worker, No PWA Manifest)
    // -----------------------------------------------------------------------
    const t0 = Date.now();
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    const landingLoadMs = Date.now() - t0;

    const webAppCheck = await page.evaluate(async () => {
      const faviconRes = await fetch('/favicon.ico');
      const swCount =
        'serviceWorker' in navigator
          ? (await navigator.serviceWorker.getRegistrations()).length
          : 0;
      return {
        faviconStatus: faviconRes.status,
        iconHref: document.querySelector('link[rel="icon"]')?.getAttribute('href') ?? null,
        hasManifestLink: Boolean(document.querySelector('link[rel="manifest"]')),
        hasAppleTouchIcon: Boolean(document.querySelector('link[rel="apple-touch-icon"]')),
        hasAppleCapable: Boolean(document.querySelector('meta[name="apple-mobile-web-app-capable"]')),
        hasMobileCapable: Boolean(document.querySelector('meta[name="mobile-web-app-capable"]')),
        themeMeta: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null,
        swCount,
      };
    });

    const swFileRemoved = !fs.existsSync(path.resolve(process.cwd(), 'public', 'sw.js'));
    const manifestFileRemoved = !fs.existsSync(
      path.resolve(process.cwd(), 'public', 'manifest.webmanifest')
    );

    const webAppOk =
      webAppCheck.faviconStatus === 200 &&
      webAppCheck.iconHref === '/favicon.ico' &&
      !webAppCheck.hasManifestLink &&
      !webAppCheck.hasAppleTouchIcon &&
      !webAppCheck.hasAppleCapable &&
      !webAppCheck.hasMobileCapable &&
      webAppCheck.themeMeta === '#111113' &&
      webAppCheck.swCount === 0 &&
      swFileRemoved &&
      manifestFileRemoved;
    recordResult(
      '1. Standard browser web app configuration (no service worker, no PWA manifest, favicon intact)',
      webAppOk,
      `favicon=${webAppCheck.faviconStatus}, swRegistrations=${webAppCheck.swCount}, manifestTag=${webAppCheck.hasManifestLink}, landingLoad=${landingLoadMs}ms`
    );

    // -----------------------------------------------------------------------
    // 2. Unauthenticated Route Guards + Multi-Tab + Browser Back/Forward
    // -----------------------------------------------------------------------
    await page.goto(`${BASE_URL}/app`, { waitUntil: 'networkidle' });
    const guardedAppUrl = new URL(page.url()).pathname;
    await page.goto(`${BASE_URL}/settings`, { waitUntil: 'networkidle' });
    const guardedSettingsUrl = new URL(page.url()).pathname;
    await page.goto(`${BASE_URL}/devices`, { waitUntil: 'networkidle' });
    const guardedDevicesUrl = new URL(page.url()).pathname;

    // Navigation & browser Back/Forward check
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await page.locator('a[href="/login"]').first().click();
    await page.waitForURL('**/login');
    await page.locator('a[href="/register"]').first().click();
    await page.waitForURL('**/register');
    await page.goBack();
    await page.waitForURL('**/login');
    await page.goForward();
    await page.waitForURL('**/register');

    // Second concurrent tab on same origin
    const tab2 = await context.newPage();
    tab2.on('pageerror', (err) => pageErrors.push(`tab2: ${err.message}`));
    await tab2.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    const tab2Heading = await tab2.locator('h1').first().textContent();
    await tab2.close();

    const navOk =
      guardedAppUrl === '/' &&
      guardedSettingsUrl === '/' &&
      guardedDevicesUrl === '/' &&
      Boolean(tab2Heading && tab2Heading.length > 0);
    recordResult(
      '2. Protected route guards, Back/Forward history & multi-tab',
      navOk,
      `guards=[${guardedAppUrl},${guardedSettingsUrl},${guardedDevicesUrl}], tab2Loaded=${Boolean(tab2Heading)}`
    );

    // -----------------------------------------------------------------------
    // 3. Corrupted IndexedDB Record Normalization & QuotaExceededError Resilience
    // -----------------------------------------------------------------------
    const persistenceRes = await page.evaluate(async () => {
      const { db } = await import('/src/database/db.ts');
      await db.open();
      const { loadApplicationState, normalizeApplicationRecord } = await import(
        '/src/services/localPersistenceService.ts'
      );
      const { stateCaptureService } = await import('/src/services/stateCaptureService.ts');
      const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');

      // 3a. Put a deliberately corrupted / partial record into IndexedDB
      const corruptId = 'draft:corrupt-user-99';
      await db.applications.put({
        id: corruptId,
        userId: 'corrupt-user-99',
        schemaVersion: 0,
        localVersion: 3,
        cloudVersion: 0,
        baseVersion: 0,
        lastOperationId: null,
        deviceId: 'dev-1',
        lastEditedAt: new Date().toISOString(),
        lastSyncedAt: null,
        hasUnsyncedChanges: true,
        // Intentionally broken nested structures:
        formData: { personal: { fullName: 'Recovered Student' } },
        workingContext: { currentSection: 99 },
        baseFormData: null,
      });

      const healed = await loadApplicationState(corruptId, 'corrupt-user-99');
      const healedOk = Boolean(
        healed &&
          healed.formData.personal.fullName === 'Recovered Student' &&
          healed.formData.personal.email === '' &&
          healed.formData.education.collegeName === '' &&
          Array.isArray(healed.formData.skillsAndProjects.skills) &&
          Array.isArray(healed.formData.documents) &&
          healed.workingContext.currentSection === 1 &&
          healed.workingContext.sectionScrollPositions[1] === 0 &&
          typeof normalizeApplicationRecord === 'function'
      );

      // 3b. Simulate QuotaExceededError on db.applications.put and db.documents.put
      const origAppPut = db.applications.put.bind(db.applications);
      const origDocPut = db.documents.put.bind(db.documents);

      useApplicationStore.setState({
        authUser: { id: 'corrupt-user-99', email: 'q@test.edu' },
        authStatus: 'authenticated',
        isAuthInitialized: true,
        isHydrated: true,
        isHydrating: false,
        record: healed,
        syncDetail: 'saved_locally',
        syncError: null,
      });

      const quotaErr = new DOMException('Quota exceeded', 'QuotaExceededError');
      db.applications.put = async () => {
        throw quotaErr;
      };
      useApplicationStore.getState().updatePersonalField('city', 'QuotaCity');
      await stateCaptureService.flushNow();
      const afterFormQuota = useApplicationStore.getState();

      db.applications.put = origAppPut;
      db.documents.put = async () => {
        throw quotaErr;
      };
      const docRes = await useApplicationStore
        .getState()
        .attachDocument('profile_photo', new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }));
      const afterDocQuota = useApplicationStore.getState();

      db.documents.put = origDocPut;
      await db.applications.delete(corruptId);

      return {
        healedOk,
        formQuotaHandled:
          afterFormQuota.syncDetail === 'error' &&
          afterFormQuota.syncIndicator === 'Sync error' &&
          /storage space is full/i.test(afterFormQuota.syncError || ''),
        docQuotaHandled:
          docRes.ok === false &&
          /storage space is full/i.test(docRes.error || '') &&
          afterDocQuota.syncDetail === 'error',
        unhandledCount: (window.__unhandledRejections || []).length,
      };
    });

    const persistenceOk =
      persistenceRes.healedOk &&
      persistenceRes.formQuotaHandled &&
      persistenceRes.docQuotaHandled &&
      persistenceRes.unhandledCount === 0;
    recordResult(
      '3. Corrupted record normalization & QuotaExceededError handling',
      persistenceOk,
      JSON.stringify(persistenceRes)
    );

    // -----------------------------------------------------------------------
    // 4. Full 5-Section Workflow, Field Validation, XSS URL Sanitization & File Validation
    // -----------------------------------------------------------------------
    await seedMockAuthenticatedSession(page);
    await page.evaluate(() => {
      window.history.pushState({}, '', '/app');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitForSelector('#personal-fullName', { timeout: 10_000 });

    // 4a. Test invalid inline validation in Section 1 (Personal)
    await page.fill('#personal-email', 'not-an-email');
    await page.fill('#personal-mobileNumber', '123');
    await page.fill('#personal-dateOfBirth', '2099-01-01');
    const s1Errors = await page.locator('[role="alert"]').allTextContents();
    const s1ValidationCaught =
      s1Errors.some((t) => /valid email/i.test(t)) &&
      s1Errors.some((t) => /valid phone/i.test(t)) &&
      s1Errors.some((t) => /valid past date/i.test(t));

    // Fill valid Section 1
    await page.fill('#personal-fullName', 'Priya Sharma');
    await page.fill('#personal-dateOfBirth', '2003-06-15');
    await page.selectOption('#personal-gender', 'Female');
    await page.fill('#personal-email', 'priya.sharma@university.edu');
    await page.fill('#personal-mobileNumber', '+1 555-234-5678');
    await page.fill('#personal-address', '420 University Ave');
    await page.fill('#personal-city', 'Palo Alto');
    await page.fill('#personal-state', 'CA');
    await page.fill('#personal-postalCode', '94301');

    // Go to Section 2 via Save and Continue
    await page.getByRole('button', { name: 'Save and Continue' }).click();
    await page.waitForSelector('#education-collegeName');

    // Test invalid CGPA & Graduation Year
    await page.fill('#education-cgpa', 'not-a-number');
    await page.fill('#education-graduationYear', '9999');
    const s2Errors = await page.locator('[role="alert"]').allTextContents();
    const s2ValidationCaught =
      s2Errors.some((t) => /valid numeric cgpa/i.test(t)) &&
      s2Errors.some((t) => /4-digit graduation year/i.test(t));

    // Fill valid Section 2
    await page.fill('#education-collegeName', 'School of Engineering');
    await page.fill('#education-university', 'Pacific State University');
    await page.fill('#education-degree', 'B.Tech');
    await page.fill('#education-branch', 'Computer Science');
    await page.selectOption('#education-currentAcademicYear', '4th Year');
    await page.selectOption('#education-currentSemester', 'Semester 7');
    await page.fill('#education-cgpa', '9.2 / 10');
    await page.fill('#education-graduationYear', '2027');

    // Test Previous/Next preserves data
    await page.getByRole('button', { name: 'Previous' }).click();
    await page.waitForSelector('#personal-fullName');
    const preservedName = await page.inputValue('#personal-fullName');
    await page.getByRole('button', { name: 'Save and Continue' }).click();
    await page.waitForSelector('#education-collegeName');
    const preservedCollege = await page.inputValue('#education-collegeName');

    // Go to Section 3 (Skills & Projects)
    await page.getByRole('button', { name: 'Save and Continue' }).click();
    await page.waitForSelector('#skills-technical-input');

    await page.fill('#skills-technical-input', 'Distributed Systems');
    await page.press('#skills-technical-input', 'Enter');
    await page.fill('#skills-language-input', 'TypeScript');
    await page.press('#skills-language-input', 'Enter');
    await page.fill('#skills-framework-input', 'React');
    await page.press('#skills-framework-input', 'Enter');

    // Test XSS javascript: URL blocked on Add project
    await page.fill('#new-project-title', 'Unsafe Link Probe');
    await page.fill('#new-project-description', 'Testing protocol validation.');
    await page.fill('#new-project-link', 'javascript:alert(1)');
    await page.getByRole('button', { name: 'Add project' }).click();
    const xssProjectErr = await page.locator('[role="alert"]').first().textContent();
    const xssAddBlocked = Boolean(xssProjectErr && /http:\/\/ or https:\/\//i.test(xssProjectErr));

    // Add valid https project
    await page.fill('#new-project-link', 'https://github.com/student/continuum-demo');
    await page.getByRole('button', { name: 'Add project' }).click();
    await page.fill('#skills-achievements', 'Dean List 2025, National Coding Fellowship');

    // Go to Section 4 (Documents)
    await page.getByRole('button', { name: 'Save and Continue' }).click();
    await page.waitForSelector('#upload-profile_photo');

    // 4b. Test Document Validation: reject .exe / .html / 0-byte / >5MB
    await page.setInputFiles('#upload-profile_photo', {
      name: 'malware.html',
      mimeType: 'text/html',
      buffer: Buffer.from('<script>alert(1)</script>'),
    });
    const badTypeMsg = await page.locator('[role="alert"]').first().textContent();
    const badTypeBlocked = Boolean(badTypeMsg && /not a supported file type/i.test(badTypeMsg));

    await page.setInputFiles('#upload-profile_photo', {
      name: 'empty.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(0),
    });
    const emptyFileMsg = await page.locator('[role="alert"]').first().textContent();
    const emptyFileBlocked = Boolean(emptyFileMsg && /empty \(0 bytes\)/i.test(emptyFileMsg));

    await page.setInputFiles('#upload-profile_photo', {
      name: 'oversized.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(6 * 1024 * 1024, 1),
    });
    const bigFileMsg = await page.locator('[role="alert"]').first().textContent();
    const bigFileBlocked = Boolean(bigFileMsg && /exceeds the 5 MB/i.test(bigFileMsg));

    // Attach valid documents for all 3 required slots + verify replace works cleanly
    await page.setInputFiles('#upload-profile_photo', {
      name: 'photo-v1.png',
      mimeType: 'image/png',
      buffer: PNG_1X1,
    });
    await page.waitForTimeout(150);
    await page.setInputFiles('#upload-profile_photo', {
      name: 'photo-v2.png',
      mimeType: 'image/png',
      buffer: PNG_1X1,
    });
    await page.setInputFiles('#upload-resume', {
      name: 'resume.pdf',
      mimeType: 'application/pdf',
      buffer: PDF_MINIMAL,
    });
    await page.setInputFiles('#upload-academic_certificate', {
      name: 'transcript.pdf',
      mimeType: 'application/pdf',
      buffer: PDF_MINIMAL,
    });
    await page.waitForTimeout(250);

    // Go to Section 5 (Review & Submit)
    await page.getByRole('button', { name: 'Save and Continue' }).click();
    await page.waitForSelector('text=1. Personal Details');

    // 4c. Defense-in-depth XSS check: inject a javascript: URL directly into store project and confirm NO <a href="javascript:..."> renders!
    const xssAnchorCount = await page.evaluate(async () => {
      const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
      const rec = useApplicationStore.getState().record;
      const projId = rec.formData.skillsAndProjects.projects[0].id;
      const origLink = rec.formData.skillsAndProjects.projects[0].link;
      useApplicationStore.getState().updateProject(projId, { link: 'javascript:alert(1)' });
      await new Promise((r) => setTimeout(r, 80));
      const badLinks = document.querySelectorAll('a[href^="javascript:"]').length;
      const submitBtnDisabledWithBadLink = Boolean(
        Array.from(document.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('Submit Application')
        )?.disabled
      );
      // Restore valid link
      useApplicationStore.getState().updateProject(projId, { link: origLink });
      await new Promise((r) => setTimeout(r, 80));
      return { badLinks, submitBtnDisabledWithBadLink };
    });

    // Check Escape closes confirmation modal, then actually submit & test duplicate submit prevention
    await page.getByRole('button', { name: 'Submit Application' }).click();
    await page.waitForSelector('[role="dialog"]');
    await page.keyboard.press('Escape');
    const modalClosedByEscape = (await page.locator('[role="dialog"]').count()) === 0;

    // Submit application for real
    await page.getByRole('button', { name: 'Submit Application' }).click();
    await page.waitForSelector('[role="dialog"]');
    await page.getByRole('button', { name: 'Confirm and Submit' }).click();
    await page.waitForSelector('text=Application submitted');

    // Attempt duplicate submit directly via store -> must be rejected
    const dupSubmitRes = await page.evaluate(async () => {
      const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
      return useApplicationStore.getState().submitApplication();
    });

    // Confirm no manual Restore button exists anywhere
    const restoreBtnCount = await page.getByRole('button', { name: /restore/i }).count();

    const workflowOk =
      s1ValidationCaught &&
      s2ValidationCaught &&
      preservedName === 'Priya Sharma' &&
      preservedCollege === 'School of Engineering' &&
      xssAddBlocked &&
      badTypeBlocked &&
      emptyFileBlocked &&
      bigFileBlocked &&
      xssAnchorCount.badLinks === 0 &&
      xssAnchorCount.submitBtnDisabledWithBadLink === true &&
      modalClosedByEscape &&
      dupSubmitRes.ok === false &&
      /already been submitted/i.test(dupSubmitRes.error || '') &&
      restoreBtnCount === 0;

    recordResult(
      '4. Full 5-section workflow, field/file validation, XSS defense & submit lock',
      workflowOk,
      `s1=${s1ValidationCaught}, s2=${s2ValidationCaught}, xssAddBlocked=${xssAddBlocked}, xssAnchors=${xssAnchorCount.badLinks}, files=[type:${badTypeBlocked},empty:${emptyFileBlocked},size:${bigFileBlocked}], escModal=${modalClosedByEscape}, dupBlocked=${!dupSubmitRes.ok}`
    );

    // -----------------------------------------------------------------------
    // 5. Keyboard Escape on Profile Dropdown & Settings Modal
    // -----------------------------------------------------------------------
    await page.locator('header button[aria-haspopup="menu"]').click();
    await page.waitForSelector('[role="menu"]');
    await page.keyboard.press('Escape');
    const menuClosedByEsc = (await page.locator('[role="menu"]').count()) === 0;

    await page.evaluate(() => {
      window.history.pushState({}, '', '/settings');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitForSelector('text=Clear local application data');
    await page.getByRole('button', { name: 'Clear local data' }).click();
    await page.waitForSelector('[role="dialog"]');
    await page.keyboard.press('Escape');
    const settingsModalClosedByEsc = (await page.locator('[role="dialog"]').count()) === 0;

    recordResult(
      '5. Accessibility Escape key closes header menu & Settings modal',
      menuClosedByEsc && settingsModalClosedByEsc,
      `profileMenuEsc=${menuClosedByEsc}, settingsModalEsc=${settingsModalClosedByEsc}`
    );

    // -----------------------------------------------------------------------
    // 6. Responsive Viewport Audit (Mobile 390, Tablet 768, Desktop 1440)
    // -----------------------------------------------------------------------
    const viewports = [
      { label: 'mobile', width: 390, height: 844 },
      { label: 'tablet', width: 768, height: 1024 },
      { label: 'desktop', width: 1440, height: 900 },
    ];

    const overflowFailures = [];

    // Public pages (unauthenticated)
    await page.evaluate(async () => {
      const { useApplicationStore } = await import('/src/stores/useApplicationStore.ts');
      useApplicationStore.setState({ authUser: null, authStatus: 'unauthenticated', record: null });
    });
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of ['/', '/login', '/register']) {
        await page.goto(`${BASE_URL}${route}`, { waitUntil: 'networkidle' });
        const ov = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        if (ov.scrollWidth > ov.innerWidth + 1) {
          overflowFailures.push(`${vp.label}:${route} (${ov.scrollWidth}>${ov.innerWidth})`);
        }
      }
    }

    // Authenticated pages across all 3 viewports
    await seedMockAuthenticatedSession(page);
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of ['/app', '/settings', '/devices', '/conflicts']) {
        await page.evaluate((r) => {
          window.history.pushState({}, '', r);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }, route);
        await page.waitForTimeout(150);
        const ov = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        if (ov.scrollWidth > ov.innerWidth + 1) {
          overflowFailures.push(`${vp.label}:${route} (${ov.scrollWidth}>${ov.innerWidth})`);
        }
      }
    }

    recordResult(
      '6. Responsive zero horizontal overflow (390px, 768px, 1440px across all 7 routes)',
      overflowFailures.length === 0,
      overflowFailures.length === 0 ? '0 overflows across 21 viewport-route checks' : overflowFailures.join(', ')
    );

    const finalUnhandled = await page.evaluate(() => window.__unhandledRejections || []);
    unhandledRejections.push(...finalUnhandled);

    const failed = results.filter((r) => r.status !== 'PASS');
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
    assert.equal(unhandledRejections.length, 0, `Unhandled rejections: ${unhandledRejections.join('; ')}`);
    assert.equal(failed.length, 0, `${failed.length} audit test(s) failed`);
    console.log(`\nALL ${results.length} PRODUCTION AUDIT CHECKS PASSED (0 page errors, 0 unhandled rejections).`);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('PRODUCTION AUDIT SUITE FAILED:', err);
  process.exit(1);
});
