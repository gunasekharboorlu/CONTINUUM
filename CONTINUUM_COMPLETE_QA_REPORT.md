# CONTINUUM — Complete Automated End-to-End QA & Readiness Report

**Audit Date:** 2026-12-06  
**Application:** CONTINUUM — Student Application Portal  
**Audit Scope:** Full 10-phase autonomous codebase, UI, workflow, security, state-recovery, simulated cross-device, controlled PWA removal, performance, defect-remediation, and final verification audit.  
**Application Delivery Model:** Standard responsive browser-based web application (Chrome, Safari, Edge, etc.) — **PWA installation, Web App Manifest, and Service Worker caching intentionally removed (N/A).**  
**Final Production Verdict:** **CONDITIONALLY READY**

---

## 1. Executive Summary & Final Verdict

CONTINUUM completed an end-to-end autonomous audit, a pre-launch verification pass, and a controlled removal of all Progressive Web App (PWA) functionality covering **46 active project files** (all 7 pages, 9 layout/UI/section components, 14 store/hook/service/database/utility modules, 7 entry/build configs, 4 SQL schema/migration files, and 5 automated test suites).

During automated reproduction, **3 active core defects** (1 High, 1 Low-Medium, 1 Low) were discovered, fixed with minimal targeted patches, and locked down with permanent automated regression tests (2 earlier PWA-only defects were superseded when PWA functionality was intentionally removed). After PWA removal and full regression re-execution, **50 of 54** automated Playwright/E2E/reliability/production/pre-launch checks pass with **0 failures** and **4 honestly reported `BLOCKED` checks** (all 4 require physical mobile hardware, a live human-accessible email inbox, or fresh disposable confirmed credentials not persisted on disk; live Supabase `anon`-role lockdown, live Supabase Auth email-confirmation settings, and the prior live 2-account multi-user + submit-lock run [`10 PASS, 0 FAIL, 1 BLOCKED`] all verified cleanly). TypeScript strict checking (`tsc --noEmit`), production bundling (`vite build`), and dependency auditing (`bun audit`: 0 vulnerabilities across 274 packages) all pass cleanly.

**Verdict: CONDITIONALLY READY** — Zero automated failures or open code defects remain, and PWA installability is no longer a launch requirement. Final production sign-off is conditional solely on completing the **3 physical/external human checks** in Section 11 (physical phone ↔ laptop sync, live inbox email-confirmation click + Supabase Redirect URL verification, and live post-submit smoke check on a fresh disposable account).

---

## 2. Pages, Routes, Components & Files Inspected (47 Total)

### Routes & Pages (7 Pages, 8 Route Paths + Catch-All)
| Route | Page Component | Guard | Audited |
|---|---|---|---|
| `/` | `src/pages/LandingPage.tsx` | `RedirectIfAuthenticated` | Desktop, Tablet, Mobile, a11y, perf |
| `/login` | `src/pages/LoginPage.tsx` | `RedirectIfAuthenticated` | Client validation, hydration stability |
| `/register` | `src/pages/RegisterPage.tsx` | `RedirectIfAuthenticated` | Client validation, password checks |
| `/app` | `src/pages/ApplicationPage.tsx` | `RequireAuth` + `PortalLayout` | All 5 sections, autosave, submit lock |
| `/application` | Redirect → `/app` | `RequireAuth` | Verified alias redirect |
| `/conflicts` | `src/pages/ConflictsPage.tsx` | `RequireAuth` + `PortalLayout` | Empty state + interactive 3-way resolution |
| `/devices` | `src/pages/DevicesPage.tsx` | `RequireAuth` + `PortalLayout` | Device list, revocation, auth-expiry guard |
| `/settings` | `src/pages/SettingsPage.tsx` | `RequireAuth` + `PortalLayout` | Sync status, clear-local modal + Escape key |
| `*` (unknown) | `CatchAllRedirect` (`src/components/AuthRouteGuards.tsx`) | Auth-aware | Signed-out → `/`, signed-in → `/app` |

### Layouts & Shared Components (9)
- `src/layouts/PortalLayout.tsx` (matte-black header, desktop sidebar, mobile bottom nav, profile dropdown, sync/conflict/revocation banners)
- `src/components/AuthRouteGuards.tsx` (`RequireAuth`, `RedirectIfAuthenticated`, `CatchAllRedirect`, `PortalAuthLoading`)
- `src/components/FormPrimitives.tsx` (`FieldWrapper`, `TextInput`, `SelectInput`, `TextAreaInput`)
- `src/components/StatusIndicator.tsx`
- `src/components/sections/PersonalDetailsSection.tsx`
- `src/components/sections/EducationDetailsSection.tsx`
- `src/components/sections/SkillsProjectsSection.tsx`
- `src/components/sections/DocumentsSection.tsx`
- `src/components/sections/ReviewSubmitSection.tsx`

### Core State, Persistence, Sync & Utilities (14)
- `src/hooks/useAutoRestoreAndSync.ts`
- `src/stores/useApplicationStore.ts`
- `src/database/db.ts` (Dexie v3 IndexedDB schema)
- `src/services/supabaseClient.ts`
- `src/services/stateCaptureService.ts`
- `src/services/localPersistenceService.ts`
- `src/services/cloudSyncService.ts`
- `src/services/recoveryService.ts`
- `src/services/conflictResolutionService.ts`
- `src/services/deviceService.ts`
- `src/types/application.ts`
- `src/utils/completion.ts`
- `src/utils/device.ts`
- `src/utils/format.ts`

### Entry, Config & Database Files (11 Active)
- `src/main.tsx`, `src/App.tsx`, `src/index.css`, `index.html`, `public/favicon.ico`, `package.json`, `tsconfig.json`, `vite.config.ts`
- *(Removed during controlled PWA removal: `public/sw.js`, `public/manifest.webmanifest`, `public/icons/icon-192.png`, `public/icons/icon-512.png`, `public/icons/icon-maskable-512.png`)*
- `supabase/schema.sql`
- `supabase/migrations/20261205_composite_snapshot_ownership.sql`
- `supabase/migrations/20261205_grant_authenticated_table_privileges.sql`
- `supabase/migrations/20261206_lock_submitted_applications_rls.sql`

### Test Suites Audited & Executed (5)
- `tests/prelaunch-verification.test.mjs` *(8 checks: cross-device, standard web-app bundle, email confirmation, post-submission)*
- `tests/complete-e2e-audit.test.mjs` *(13 checks)*
- `tests/reliability.test.mjs` *(27 checks)*
- `tests/production-audit.test.mjs` *(6 checks)*
- `tests/live-multiuser-security.test.mjs` *(11 live Supabase checks — audited & referenced from prior verified live run)*

---

## 3. Automated Test Execution Summary

### Current Post-PWA-Removal Verification Pass
| Suite / Gate | Environment Type | Total | PASS | FAIL | BLOCKED |
|---|---|---:|---:|---:|---:|
| `tests/prelaunch-verification.test.mjs` | Playwright (`dist/` non-PWA browser check, simulated cross-device, live Supabase Auth probe, post-submit smoke) | 8 | 5 | 0 | 3 |
| `tests/complete-e2e-audit.test.mjs` | Playwright (11 simulated/local + 1 live Supabase `anon` probe + 1 live write gate) | 13 | 12 | 0 | 1 |
| `tests/reliability.test.mjs` | Playwright + simulated cloud/RLS transport & Dexie IndexedDB | 27 | 27 | 0 | 0 |
| `tests/production-audit.test.mjs` | Playwright UI, validation, IndexedDB resilience, responsive (21 viewport-route checks) | 6 | 6 | 0 | 0 |
| **Subtotal — Automated Browser Suites** | | **54** | **50** | **0** | **4** |
| `tsc --noEmit` | TypeScript strict type check | 1 | 1 | 0 | 0 |
| `vite build` | Production build check (`dist/` verified free of PWA artifacts) | 1 | 1 | 0 | 0 |
| `bun audit` | Dependency vulnerability scan (274 packages) | 1 | 1 | 0 | 0 |
| Static dangerous-sink, secret & zero-PWA grep | Static security & PWA-removal scan (`src/`, `public/`, `index.html`, `dist/`) | 1 | 1 | 0 | 0 |
| **Total Verification Gates (This Pass)** | | **58** | **54** | **0** | **4** |

### Separate Live Supabase Multi-User Verification (Prior Run — Same Database & RLS Policies)
| Suite | Environment Type | Total | PASS | FAIL | BLOCKED |
|---|---|---:|---:|---:|---:|
| `TEST_VERIFY_SUBMIT_LOCK=true node tests/live-multiuser-security.test.mjs` | **Live Supabase Auth + PostgREST + Private Storage** (2 disposable accounts, publishable key only, no service role) | 11 | 10 | 0 | 1 |

*Note on the two `BLOCKED` entries:*
1. `complete-e2e-audit.test.mjs` **Check #8** is `BLOCKED` in standalone runs because disposable test credentials (`.env.live-test`) were intentionally deleted after live verification so no credentials remain on disk.
2. In the prior live run of `live-multiuser-security.test.mjs`, **Check #2** was safely `BLOCKED` because User A's test record was already `workflow_status = 'submitted'` (protected against modification), while **Check #11** live-verified the submitted-application RLS lock on User B (`submittedOk=true, ownerEditBlocked=true, ownerRevertBlocked=true, ownerDeleteBlocked=true, otherUserBlocked=true`).

---

## 4. Detailed Phase-by-Phase Results (`tests/complete-e2e-audit.test.mjs`)

| # | Phase | Check | Type | Status | Evidence |
|---:|---|---|---|---|---|
| 1 | P2 | Public routes, auth form validation & 404 catch-all redirect | Playwright UI | **PASS** | `title="CONTINUUM — Student Application Portal"`, catch-all → `/`, login & register alerts verified |
| 2 | P2 | All authenticated routes, responsive layouts (`390×844`, `768×1024`, `1440×900`), mobile nav, broken images, unlabeled inputs, console/network errors | Playwright UI | **PASS** | `/application` → `/app`, `issues=0`, `consoleErrs=0`, `pageErrs=0`, `netErrs=0`, 0 overflows, 0 broken images |
| 3 | P2 | Form validation accessibility (`aria-invalid` & `aria-describedby` linkage) | Playwright A11y | **PASS** *(fixed)* | `ariaInvalid="true"`, `describedBy="personal-email-error"` linked to visible `role="alert"` message |
| 4 | P3 | Complete 5-section workflow (incomplete submit gate, skills/projects/docs CRUD, Blob photo preview & 100% readiness) | Playwright E2E | **PASS** | `incompleteBlocked=true`, `photoLoaded=true` (`blob:` URL, `naturalWidth > 0`), `submitReady=true` |
| 5 | P3 | Blank edited project validation edge case (Section 3 rejects incomplete saved project) | Playwright E2E | **PASS** *(fixed)* | Clearing Project #2's title transitions Section 3 from complete → incomplete (`blankProjectRejected=true`) |
| 6 | P3 | Post-submit browsing & scrolling never triggers failing RLS `UPDATE` loop or `"Sync failed"` banner | Playwright + RLS Relay | **PASS** *(fixed)* | `submitOk=true`, `cloudStatus="submitted"`, `sectionSwitchedLocally=true`, `hasUnsyncedAfterBrowse=false`, `syncDetailAfterBrowse="synced"`, `syncErrorAfterBrowse=null`, `extraUpdateAttempts=0`, `inputDisabled=true` |
| 7 | P4 | Live Supabase unauthenticated (`anon`) lockdown & Storage path traversal defense | **Live Supabase** + Unit | **PASS** | `https=true`, `anonRows=[apps:0, snaps:0, dev:0]`, `anonCode=42501`, `pathTraversalBlocked=true` |
| 8 | P4 | Live two-account disposable Supabase write verification (standalone run) | **Live Supabase** | **BLOCKED** | Disposable credentials intentionally absent from environment; separately live-verified (`10 PASS, 1 BLOCKED, 0 FAIL`) |
| 9 | P5 | 3-way conflict detection, non-conflicting auto-merge & interactive `/conflicts` UI resolution | Playwright + Cloud Relay | **PASS** | Auto-merged `["State", "College name"]`, resolved `city="Seattle"`, preserved `state="IL"`, `college="MIT"`, `remainingConflicts=0` |
| 10 | P5 | Stale offline device reconciles cleanly when cloud application is already submitted | Playwright + RLS Relay | **PASS** *(fixed)* | `status="synced"`, `workflowStatus="submitted"`, `fullName="Submitted On Phone"`, `hasUnsynced=false`, `pendingAfter=0` |
| 11 | P6 | Simulated cross-device Desktop ↔ Mobile bidirectional sync, photo download, remote revocation & User B isolation (3 isolated browser contexts) | Simulated Multi-Device | **PASS** | Desktop→Mobile restored Section 2 + Stanford + photo (`12B`); Mobile→Desktop pushed Section 3 + Swift + achievements; `devices=desktop+mobile`; mobile revoked & logged out; User B blocked on DB, devices & storage |
| 12 | P7 | Non-PWA browser configuration (0 service workers, no manifest/PWA meta/install prompts, clean `public/` & `dist/`) | Playwright Browser | **PASS** *(updated)* | `swCount=0`, `manifestTag=false`, `pwaMeta=false`, `installUI=false`, `cleanPublic=true`, `cleanDist=true` |
| 13 | P7 | Performance telemetry (Navigation Timing, DOM complexity & production bundle weight) | Playwright + `dist/` | **PASS** | `domContentLoaded=1349ms`, `load=1351ms`, `domNodes=114`, `distJS=1913.7KB`, `distCSS=45.2KB` |

---

## 5. Bugs Discovered & Automatically Fixed (4 Defects)

### Bug #1 (HIGH) — Post-Submit Browsing/Scrolling & Stale Offline Sync Triggered Locked RLS `UPDATE` Failures
- **Where:** `src/stores/useApplicationStore.ts` (`setCurrentSection`, `captureScrollPosition`, `setLastActiveField`) and `src/services/cloudSyncService.ts` (`syncApplicationWithCloud`).
- **Baseline Reproduction:**
  - Switching sections or scrolling after submitting an application incremented `localVersion`, marked `hasUnsyncedChanges = true`, and fired **2 failing cloud `UPDATE` requests** against the submitted RLS-locked row, displaying `"Concurrent cloud update detected. Retrying safely."` and `"Sync error"` permanently.
  - A secondary offline device holding stale `in_progress` edits syncing after the primary device already submitted entered a broken `conflict` state (`pendingAfter = 1`) that could never be pushed to the locked cloud row.
- **Minimal Safe Fix Applied:**
  - In `useApplicationStore.ts`: allowed read-only in-memory section navigation when `workflowStatus === 'submitted'` without mutating `localVersion`, setting `hasUnsyncedChanges`, or queuing cloud writes; returned early in `captureScrollPosition` and `setLastActiveField` when submitted.
  - In `cloudSyncService.ts`: when `cloudRow.workflow_status === 'submitted'`, reconciled local state cleanly to the authoritative submitted cloud snapshot (`hasUnsyncedChanges = false`), ran document cleanups, cleared pending outbox entries for that application, and returned `{ status: 'synced' }` without attempting `updateApplication`.
- **Regression Coverage:** `tests/complete-e2e-audit.test.mjs` Checks `#6` and `#10` (both failed before fix, both pass after fix).

### Bug #2 (SUPERSEDED — PWA Functionality Intentionally Removed)
- **Status:** **Not Applicable (Superseded).** Earlier PWA manifest/icon work was intentionally removed as part of the product decision to ship CONTINUUM strictly as a standard responsive browser web application without Service Worker caching or Home Screen installation. `public/favicon.ico` remains intact as the standard browser tab icon.

### Bug #3 (LOW-MEDIUM) — Missing Screen-Reader Validation Error Binding (`aria-invalid` / `aria-describedby`)
- **Where:** `src/components/FormPrimitives.tsx`, `src/components/sections/PersonalDetailsSection.tsx`, `src/components/sections/EducationDetailsSection.tsx`, `src/components/sections/SkillsProjectsSection.tsx`.
- **Baseline Reproduction:** Invalid fields rendered visible `role="alert"` error text, but inputs had `aria-invalid=null` and `aria-describedby=null`, breaking programmatic error association for screen readers.
- **Minimal Safe Fix Applied:** Added `id={`${id}-error`}` on the error element in `FieldWrapper` and bound `aria-invalid` + `aria-describedby` on validated inputs (`personal-dateOfBirth`, `personal-email`, `personal-mobileNumber`, `education-cgpa`, `education-graduationYear`, `project-link-${project.id}`).
- **Regression Coverage:** `tests/complete-e2e-audit.test.mjs` Check `#3` (failed before fix, passes after fix).

### Bug #4 (LOW) — Blank Edited Second Project Allowed Submission
- **Where:** `src/utils/completion.ts` (`evaluateApplicationCompletion`).
- **Baseline Reproduction:** Section 3 validated projects using `projectsList.some(...)`; adding 2 projects and later clearing Project #2's title or description still left Section 3 marked 100% complete and submittable (`blankProjectRejected=false`).
- **Minimal Safe Fix Applied:** Checked `hasIncompleteProject = projectsList.some((proj) => !isFilled(proj.title) || !isFilled(proj.description))` and required `projectsList.length > 0 && !hasIncompleteProject && !hasInvalidProjectLink` with explicit feedback (`"Complete title and description for all projects"`).
- **Regression Coverage:** `tests/complete-e2e-audit.test.mjs` Check `#5` (failed before fix, passes after fix).

---

## 6. Security Audit Findings

- **Authentication & Route Protection (PASS):** `RequireAuth` gates `/app`, `/conflicts`, `/devices`, and `/settings` on both `authUser` and strict record ownership (`record.userId === authUser.id && record.id === getApplicationStorageId(authUser.id)`). `sessionEpoch` invalidates stale async responses across logout and account switches.
- **Secrets & Publishable-Key Boundary (PASS):** Frontend only reads `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. `isSafePublishableKey()` explicitly rejects `sb_secret_*` keys. Zero `service_role` keys, secrets, or credentials exist in source, logs, or `dist/`.
- **Live Unauthenticated (`anon`) Lockdown (PASS — Live Verified):** Direct queries as `anon` against `student_applications`, `application_snapshots`, and `user_devices` returned `0` rows (`42501` permission denied).
- **Database RLS & Submitted-Application Lock (PASS — Live Verified Prior Run + Simulated Verified):**
  - Row-level isolation enforced on `student_applications`, `application_snapshots`, and `user_devices`.
  - Composite FK `(application_id, user_id)` + `EXISTS` policy prevent cross-user snapshot injection.
  - `20261206_lock_submitted_applications_rls.sql` locks `UPDATE`/`DELETE` once `workflow_status = 'submitted'` (preserving `in_progress` edits and `in_progress -> submitted` transition).
- **Private Storage Security (PASS):** `application-documents` is private (`public = false`), limited to 10 MB, enforced by folder-prefix RLS `auth.uid()::text = (storage.foldername(name))[1]`, and client-side `isValidUserStoragePath()` blocks `..`, backslashes, and foreign user prefixes.
- **XSS & Unsafe Sinks (PASS):** 0 occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `document.write`, `window.open`, or `window.alert`. Project URLs are strictly sanitized to `http:`/`https:`.
- **Dependencies (PASS):** `bun audit` found **0 vulnerabilities** across 274 packages.

---

## 7. Performance & Build Findings

| Metric | Measured Value | Assessment |
|---|---|---|
| Dev-server Landing `DOMContentLoaded` | `1,349 ms` | Good (local Vite dev server) |
| Dev-server Landing `load` | `1,351 ms` | Good |
| Landing DOM Node Count | `114` nodes | Lightweight |
| Production CSS Bundle (`dist/assets/index-*.css`) | `45.2 KB` raw | Very lightweight |
| Production JS Bundle (`dist/assets/index-*.js`) | `1,913.7 KB` raw | Functional; single unsplit chunk (see recommendation below) |
| Browser Favicon (`public/favicon.ico`) | HTTP `200` | Preserved; all PWA icons/manifest/SW removed |

**Non-Blocking Performance & Hygiene Observations (Not Auto-Changed to Preserve Architecture):**
1. **Single JS Bundle Chunk (`1.91 MB` raw / `385.3 KB` gzip):** Vite currently bundles `react`, `react-router-dom`, `@supabase/supabase-js`, `dexie`, `zustand`, and `lucide-react` into one entry chunk. Adding route-level `React.lazy()` and `build.rollupOptions.output.manualChunks` in a future maintenance pass would significantly speed up initial load on slow mobile networks.
2. **Unused Template Dependencies in `package.json`:** `@google/genai`, `express`, `dotenv`, and `motion` remain listed in `package.json` from the project template; none are imported anywhere in `src/` and none are bundled into `dist/`.
3. **Baseline Schema Drift (`supabase/schema.sql`):** `supabase/schema.sql` retains the initial baseline DDL while the three incremental migrations in `supabase/migrations/` represent the live hardened RLS policies. Any fresh environment bootstrap must apply `schema.sql` followed by all migrations in chronological order.

---

## 8. Cross-Device & Recovery Verification Scope

- **Automated Simulated Cross-Device Testing (PASS):** Executed across **3 isolated Playwright browser contexts** simultaneously (`1440×900` Linux Chrome Desktop User A, `390×844` iOS Safari UA Mobile User A, and independent User B context) sharing an RLS-enforcing cloud relay. Verified Desktop→Mobile restoration (Section 2, fields, profile photo download), Mobile→Desktop bidirectional sync (Section 3, skills, achievements), dual device registration (`desktop + mobile`), remote mobile session revocation (clearing session & blocking future writes), and User B complete isolation.
- **State Recovery & Outbox Reliability (PASS — 27/27 tests):** Verified debounced + immediate local IndexedDB capture, browser refresh/restart restoration (when online), offline edits + reconnect sync, duplicate/idempotent operation handling, in-flight edit preservation, 3-way conflict detection + UI resolution, stale session rejection, corrupted IndexedDB healing, and `QuotaExceededError` graceful handling.
- **Offline Capability Boundary (Non-PWA Web App Architecture):**
  - **Supported:** Offline editing inside an already-open browser session, local persistence of application fields/documents in IndexedDB (`Dexie`), durable local sync outbox queueing, and automatic cloud synchronization + conflict resolution once network connectivity returns.
  - **Not Supported (Intentionally, Without a Service Worker):** Opening the website URL from scratch while completely offline, reloading a closed browser tab while offline, or launching as an installed standalone PWA app. An active internet connection is required to load the initial HTML/JS/CSS page shell from the web server.

---

## 9. Manual / Physical Verification Still Required (Cannot Be Fully Automated)

| Item | Status / Reason | Recommended Human Check |
|---|---|---|
| **1. Physical Mobile + Desktop Cross-Device Test** | **Required** — Playwright simulates mobile viewports & User-Agent strings on Linux Chromium, not real iOS Safari / Android Chrome IndexedDB eviction, background tab suspension, or cellular offline/online transitions. | Sign into a disposable account on a physical phone + laptop against the deployed HTTPS URL; test cross-device restore, in-tab offline edit → reconnect sync → document preview → device revocation. |
| **2. PWA Installation (Android & iOS)** | **Intentionally Removed / Not Applicable (N/A)** — PWA manifest, service worker, and installability were deliberately removed; CONTINUUM is delivered strictly as a responsive browser web application. | No action required. |
| **3. Live Registration Email Confirmation & Rate Limits** | **Required** — Autonomous headless tests do not have access to an email inbox to click Supabase confirmation links or verify custom SMTP deliverability. | Register a fresh disposable account on the deployed site, verify confirmation email delivery, confirm account, and sign in. |
| **4. Post-Deploy Live Smoke Test of Submitted-App Browsing** | **Required** — Bug #1 fix was verified against an RLS-enforcing relay locally; live disposable credentials were not persisted for this run. | On a disposable account after deployment, submit a complete draft, click through Sections 1–5 and scroll, and confirm status stays `Saved` with zero error banner. |

---

## 10. Remaining Production Risks

- **Low Risk — Slow 3G First-Load Latency:** Until route/vendor code-splitting is added, first-time uncached mobile visitors download the single JS bundle (`1,913.7 KB` raw / `~385 KB` gzipped) before hydration (repeat visits rely on normal browser HTTP caching rather than a service worker).
- **Expected Architectural Constraint — Offline Cold Start Not Supported:** Because service worker app-shell caching was intentionally removed, students must have internet access to open or hard-reload the portal URL. Once the portal is open in the browser, brief or extended offline drops during form filling are safely absorbed by IndexedDB and synced automatically on reconnect.
- **Low Risk — Fresh DB Bootstrap Ordering:** Operators deploying to a brand-new Supabase project must run `supabase/schema.sql` AND all 3 files in `supabase/migrations/` (not `schema.sql` alone) to ensure composite snapshot ownership, `anon` revocation, and submitted-application RLS locks are active.
- **Low Risk — Live Auth Rate Limiting / Email Provider Quotas:** Default Supabase free-tier email sending has strict hourly rate limits; configure custom SMTP in Supabase Auth settings before opening admissions to large student cohorts.
- **Medium Operational Check — Supabase Auth Redirect URL Allowlist:** `signUpWithEmail()` and `resendConfirmationEmail()` pass `${window.location.origin}/login?confirmed=1` as `emailRedirectTo`. Before launch, verify that your deployed HTTPS origin (and `/login?confirmed=1` or `/**`) is listed in **Supabase Dashboard → Authentication → URL Configuration → Redirect URLs**; otherwise Supabase falls back to the default Site URL.

---

## 11. Final Pre-Launch & Controlled PWA Removal Verification (`tests/prelaunch-verification.test.mjs`)

### Controlled PWA Removal Audit (Completed & Verified)
- **Removed:**
  - `/public/sw.js` (service worker and app-shell cache)
  - `/public/manifest.webmanifest` (Web App Manifest)
  - `/public/icons/` (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`)
  - Service worker registration block in `src/main.tsx`
  - PWA-specific `<meta>` and `<link>` declarations in `index.html` (`manifest`, `apple-touch-icon`, `apple-mobile-web-app-*`, `mobile-web-app-capable`, `192×192` PWA icon link)
  - Obsolete PWA installability assertions across `tests/production-audit.test.mjs`, `tests/complete-e2e-audit.test.mjs`, and `tests/prelaunch-verification.test.mjs` (replaced with explicit non-PWA browser verification)
- **Preserved Intact:**
  - Standard `<link rel="icon" href="/favicon.ico" />` and `<meta name="theme-color" content="#111113" />`
  - Full React SPA, responsive Desktop/Tablet/Mobile browser layouts, Supabase Auth & email confirmation, PostgreSQL RLS & submitted-application lock, Dexie/IndexedDB local persistence, Zustand state store, in-session offline editing, durable sync outbox, automatic reconnect sync, cross-device recovery, conflict resolution, private Storage document uploads, and read-only submitted-application protection.
- **Zero-Reference Verification:** Static grep across `src/`, `public/`, `index.html`, `package.json`, `vite.config.ts`, `tsconfig.json`, and `metadata.json` returned **0 PWA references**; `public/` contains only `favicon.ico`, and rebuilt `dist/` contains only `assets/`, `favicon.ico`, and `index.html`.

### Pre-Launch Suite Execution Results (`tests/prelaunch-verification.test.mjs`: 5 PASS, 0 FAIL, 3 BLOCKED)

| # | Track | Check | Environment | Status | Evidence |
|---:|---|---|---|---|---|
| 1 | Cross-Device | Laptop (`1440×900`) ↔ Mobile (`390×844` iOS UA) bidirectional sync across all 5 sections, unfinished workflow recovery, offline edit + reload + reconnect, zero duplicates | Simulated (2 isolated Playwright contexts + RLS relay) | **PASS** | `desktop->mobile(sec=4,docs=3,photo=12B)`, `offlineReload(city=San Diego,sec=3)`, `mobile->desktop(city=San Diego,ts=true,pct=100%)`, `snaps=2`, `devices=2` |
| 2 | Cross-Device | Physical mobile phone + physical laptop live Supabase cross-device test | **Physical Hardware + Live Supabase** | **BLOCKED** | Requires human execution on a real phone and laptop (see Playbook 11.1 below) |
| 3 | Web App | Production `dist/` standard browser load (Desktop `1440×900` & Mobile `390×844`), zero service workers, zero PWA metadata/manifest/install prompts, HTTP 200 favicon & clean bundle | Production `dist/` build + Playwright Chromium | **PASS** | `desktopOverflow=false`, `mobileOverflow=false`, `swCount=0`, `favicon=200`, `manifestTag=false`, `pwaMeta=false`, `cleanDist=true` |
| — | PWA Install | Physical Android Chrome & iOS Safari home-screen install & standalone launch | N/A | **INTENTIONALLY REMOVED / N/A** | PWA functionality was deliberately removed; CONTINUUM runs in standard desktop and mobile browsers |
| 5 | Email Confirm | Live Supabase Auth `/auth/v1/settings` configuration probe (non-destructive) | **Live Supabase** | **PASS** | `http=200`, `emailEnabled=true`, `disableSignup=false`, `mailerAutoconfirm=false` (`confirmationRequired=true`) |
| 6 | Email Confirm | `/register` confirmation UI, resend flow, `/login?confirmed=1`, `/login#type=signup`, and expired-link callback handling | Playwright UI | **PASS** | `queryConfirmed=true`, `hashConfirmed=true`, `expiredAlert=true`, `prefilledEmail=disposable.qa@university.edu` |
| 7 | Email Confirm | Live confirmation email delivery, clicking inbox link, redirect & session establishment | **Live Supabase + Real Inbox** | **BLOCKED** | Requires a real human-accessible inbox and Supabase Dashboard Redirect URL check (see Playbook 11.2 below) |
| 8 | Post-Submit | Complete & submit via real UI modal, browse & scroll all 5 sections, verify read-only controls, zero failed `UPDATE`s, zero error banners, and stale offline device reconciliation | Playwright (2 contexts + strict RLS relay) | **PASS** | `sectionsReadOnly=true`, `extraUpdates=0`, `blockedRlsUpdates=0`, `primarySync=Saved`, stale device adopted `(status=submitted, city=Berkeley, pending=0, conflicts=0)` |
| 9 | Post-Submit | Live Supabase post-submission smoke test using fresh disposable confirmed account | **Live Supabase** | **BLOCKED** | Requires a fresh disposable confirmed account (existing user/test records untouched; live RLS lock itself passed earlier in `live-multiuser-security.test.mjs` Check `#11`) |

---

### Human Pre-Launch Execution Playbooks (For the 3 Remaining Physical / External Checks)

#### 11.1 Physical Cross-Device Playbook (Disposable Unsubmitted Account)
1. **Laptop (Desktop Chrome/Edge):** Sign in with a fresh disposable unsubmitted account at the deployed HTTPS URL. Complete Section 1 (Personal), Section 2 (Education), Section 3 (Skills & Projects), and upload a photo + PDF in Section 4 (Documents). Pause on Section 4 until the top status indicator reads **Saved**.
2. **Physical Mobile Phone (iOS Safari or Android Chrome):** Sign in with the same disposable account. Confirm the portal opens directly on **Section 4**, shows all uploaded documents + photo preview, and preserves all fields in Sections 1–3.
3. **Mobile In-Session Offline Edit & Reconnect Sync:** Keeping the portal tab open, enable **Airplane Mode** on the phone. Navigate to Section 1, change `City`, navigate to Section 3, add a skill, and confirm the UI shows **Offline** while retaining your edits in local IndexedDB. *(Note: Do not close the tab and cold-open the URL while offline — without a service worker, an internet connection is required to load the page shell.)*
4. **Reconnect & Bidirectional Check:** Disable Airplane Mode. Confirm status transitions to **Saved**. Refresh or refocus the **Laptop** browser and verify the updated `City`, new skill, active Section 3, and zero duplicate items or lost fields from Sections 1–4.
5. **Cleanup:** Sign out on both devices (do not modify any real user's application).

#### 11.2 Live Email Confirmation Playbook (Disposable Inbox)
1. In **Supabase Dashboard → Authentication → URL Configuration**, verify **Site URL** and **Redirect URLs** include your deployed HTTPS URL (e.g., `https://<your-domain>/login?confirmed=1`).
2. Visit `/register` on the deployed HTTPS URL and register a fresh disposable email address you can open.
3. Confirm the UI displays **"Confirm your email address"** and that the confirmation email arrives in your inbox (check Spam if using Supabase default mailer).
4. Click the confirmation link in the email. Confirm it redirects to `/login?confirmed=1` (or automatically establishes a session and redirects cleanly to `/app` with zero URL error).
5. If redirected to `/login?confirmed=1`, verify the confirmation banner appears, sign in with the disposable password, and verify `/app` loads with an isolated empty application.

#### 11.3 Live Post-Submission Smoke Playbook (Same Disposable Account)
1. Using the disposable account from 11.1/11.2 (and optionally keeping a second browser logged in and offline at an older `in_progress` draft), finish all 5 sections and click **Submit Application → Confirm and Submit**.
2. Wait for status to show **Saved**, then click through **Sections 1, 2, 3, 4, and 5** and scroll up and down on each page.
3. Confirm: all inputs/buttons are read-only, all saved fields & documents remain visible, browser DevTools Network tab shows **zero failed `PATCH`/`UPDATE` requests**, status remains **Saved**, and no error or conflict banner appears.
4. Reconnect the second (stale offline) device and refresh/focus it; confirm it cleanly adopts the submitted read-only application with zero conflict loop.
5. Delete the disposable test user from Supabase Auth afterward.

---

### Final Launch Readiness Verdict
- **Status:** **CONDITIONALLY READY**
- **PWA Installation Status:** **Intentionally Removed / Not Applicable (N/A)** — no longer a launch requirement.
- **Automated Gate Total:** **50 PASS / 0 FAIL / 4 BLOCKED** across all 4 automated browser/E2E suites (`prelaunch-verification.test.mjs`, `complete-e2e-audit.test.mjs`, `reliability.test.mjs`, `production-audit.test.mjs`), plus **4/4 PASS** on `tsc --noEmit`, `vite build`, `bun audit` (0 vulnerabilities), and static security/PWA-removal grep, plus **10 PASS / 0 FAIL / 1 BLOCKED** on the prior live multi-user Supabase + submit-lock verification.
- **Condition to flip to UNCONDITIONALLY READY:** Execute Playbooks **11.1–11.3** once on a physical phone + laptop against the deployed HTTPS URL using a disposable account and confirm zero issues.

