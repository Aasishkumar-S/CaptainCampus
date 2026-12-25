# Captain Campus — Development Handoff and Continuation Plan

This document is a transfer-ready summary of the Captain Campus workspace, completed work, implementation decisions, verification evidence, remaining limitations, and the recommended process for continuing development in another ChatGPT/Codex account.

> Security note: this document intentionally excludes passwords, API keys, service-account contents, authentication tokens, signing keys, environment-variable values, FCM registration tokens, and private credentials. Keep those values only in their original protected locations.

## 1. Project purpose

Captain Campus is a campus transportation platform consisting of:

- An administrator web portal for fleet, routes, students, drivers, devices, trips, reports, announcements, settings, and live operations.
- A backend API and Firebase integration for authentication, authorization, data integrity, telemetry, notifications, reports, and auditability.
- A Student Flutter Android application for routes, stops, favorites, preferred boarding stops, live bus tracking, notifications, boarding guidance, profile, and settings.
- A separate Driver Flutter Android application for secure driver access, device pairing, assigned buses and trips, consent-based GPS sharing, active-trip control, and tracking status.
- ESP32 GPS-device compatibility and an isolated simulator for telemetry testing.

The project is designed to remain on Firebase Spark and to use OpenStreetMap rather than a paid map provider.

## 2. Workspace and Git state

- Workspace: `C:\projects\captain-campus`
- Development branch: `fix/captain-campus-stabilization`
- Original baseline branch: `master`
- Baseline commit before stabilization work: `8e9be2d`
- Local backup: `D:\CaptainCampus_Backup`
- Existing working-tree changes were deliberately preserved throughout the work. They must not be reset, cleaned, staged, committed, pushed, or overwritten without explicit approval.
- The backup preserves source, history, Android configuration, fonts, Firebase configuration needed for local development, verified artifacts, and approved non-reproducible files. Reproducible dependency directories and generated caches were excluded according to the approved cleanup plan.

Always run `git status --short` and inspect the branch before any new batch. Do not assume that a clean tree is expected: the preserved working-tree changes are part of the project state.

## 3. Major repository areas

The exact tree can change, but the principal areas are:

- `apps/admin` — React/TypeScript administrator portal.
- `apps/student_app` — existing Flutter Student Android application.
- `apps/driver_app` — separate Flutter Driver Android application, created during the driver-app batch.
- `backend` — Node.js/TypeScript API, Firebase Admin integration, Socket.IO, reports, notifications, telemetry, and security logic.
- `simulator` or related simulator tooling — synthetic ESP32/GPS and Firebase-emulator fixtures.
- `docs` — architecture, backend contracts, dependency plans, and this handoff document.
- Firebase emulator configuration and rules — isolated local Auth, Firestore, RTDB, and related test configuration.

## 4. Technology and dependency stack

- Backend: Node.js 22.18.0, TypeScript, Jest, Firebase Admin, Firebase emulators, Socket.IO, validation schemas, PDFKit, ExcelJS, and audit/report services.
- Admin: React, TypeScript, Vite, Vitest, Playwright, React Router DOM, Firebase Web SDK, Zod, qrcode, and existing UI/layout dependencies.
- Student and Driver: Flutter/Dart, Android Gradle, Kotlin Gradle migration, Firebase client integration, OpenStreetMap, Socket.IO clients, geolocation and foreground-service support, and `mobile_scanner` for on-device QR scanning in the Driver app.
- Android: distinct application IDs for Student, Driver, and the dedicated FCM test build; debug builds are isolated from production through explicit configuration and guarded build definitions.
- Testing: Jest, TypeScript checks, Vitest, Playwright, Flutter analyze/test, Maestro, Firebase emulators, synthetic accounts, GPS simulators, and bounded load harnesses.

No dependency should be upgraded casually. Check Node.js compatibility, licensing, advisories, migration impact, storage, and existing lockfiles before changing versions.

## 5. Implemented product features

### 5.1 Admin portal

The admin portal retains its existing branded responsive layout and now includes or supports:

- Persistent admin authentication, protected routes, role-aware access, direct URL refresh, browser Back/Forward behavior, and logout.
- Dashboard, buses, drivers, stops, routes, trips, students, announcements, reports, settings, GPS devices, and live map operations.
- Ordered route-stop assignment with save, reopen, and refresh behavior.
- Driver account management: admin-created accounts, status/suspension controls, bus assignment, revocation, and account security states.
- Tracking-source selection: ESP32 hardware tracker, Mobile GPS tracker, or Not configured.
- Device pairing via a temporary manual code and local client-side QR generation; pairing expiry is visible and re-pairing/revocation are supported.
- Device status, heartbeat, connectivity, current trip, and tracking source.
- Driver-controlled normal trip start/end while preserving admin scheduling, cancellation, and emergency controls.
- Clear loading, empty, unavailable, tracking-interrupted, and failure states; no misleading success messages.
- Reports with date filters, statistics, branded paginated PDFs, relevant tables/charts, and genuine XLSX student exports. Existing CSV exports and audit logging remain available.
- Settings persistence, including the walking-radius behavior previously tested.
- Notification settings display the authoritative five-minute arrival policy. The UI must not imply a feature is operational if its backend trigger is not enabled.
- A responsive correction was made to ensure the Driver access dialog exposes the complete QR and pairing controls at normal browser zoom.

### 5.2 Backend and Firebase

- Admin, student, and driver authentication with role-based authorization.
- Admin-created driver accounts; no public driver registration.
- Secure pairing with five-minute, single-use codes, rate limiting, expiry, revocation, one active paired installation per driver, and audit records.
- Driver access is restricted to assigned buses and trips.
- Transactional trip start/end and explicit emergency stop/interruption handling.
- Tracking sessions bind driver, installation, bus, and active trip; replayed, expired, revoked, cross-bus, and conflicting-source submissions are rejected.
- Exclusive tracking-source enforcement prevents simultaneous conflicting telemetry sources.
- Firebase rules protect user, driver, pairing, tracking-session, telemetry, notification, and audit records.
- RTDB is authoritative for high-frequency latest-location telemetry; Firestore remains authoritative for durable users, buses, routes, trips, notifications, reports, and audits.
- Ordinary accepted mobile telemetry has zero Firestore operations. RTDB stores latest location/session state with bounded writes and authenticated access.
- Shared backend caches and authenticated Socket.IO distribution reduce repeated REST polling and avoid per-viewer Firestore reads.
- Viewer subscriptions are authorized per bus/session, revalidated on refresh/reconnect, cleaned up on logout, and protected against duplicates, out-of-order events, stale data, and revoked sessions.
- ESP32 compatibility is preserved through registered-device authentication and controlled credential-migration planning.
- Quota-conscious heartbeat and telemetry handling, bounded retries, backend restart recovery, and concurrency/revocation regression tests are included.

### 5.3 Student Flutter application

- Persistent student authentication with automatic token refresh, logout, account-revocation handling, and resilience to temporary network failures.
- Navigation restoration after backgrounding, process death, force-stop, reboot, app update, and supported lifecycle transitions; selected route and nested Route Details state are restored where supported.
- Permanent light theme and responsive layouts.
- Route directory, route details, stop search, favorites, preferred boarding stop, boarding exclusion logic, Live Map, selected-bus tracking, stale/unavailable GPS states, ETA, Boarding Guidance, and Missed Bus Assistant.
- Notifications, unread badges, Mark all read, notification preferences, profile, and notification-tap navigation to the authorized bus-tracking screen.
- Student directory-related admin flows and announcement targeting were covered in earlier batches.
- Existing CSV exports and new genuine XLSX/PDF report/download capabilities are preserved on the web/backend side.
- OpenStreetMap and authenticated telemetry API are retained.

### 5.4 Driver Flutter application

Application name: **Captain Campus Driver**

Application ID: `com.captaincampus.driver`

Implemented foundations include:

- Driver-only login using admin-created accounts and persistent secure sessions.
- Manual temporary-code pairing and QR scanning through the approved on-device scanner dependency.
- Assigned bus and scheduled-trip display.
- Driver-controlled trip start/end.
- Consent, location-permission, readiness, accuracy, and authorization checks.
- Foreground tracking-service design with a visible notification and emergency stop.
- Adaptive location intervals: moving approximately every 5 seconds and stationary approximately every 30 seconds, with movement/accuracy awareness.
- Lease/session renewal, network recovery, fail-closed authorization expiry, logout/revocation termination, and interruption reporting.
- Driver map/status UI with connection, accuracy, last update, and trip information; profile and trip history foundations.
- No public registration, no tracking outside an authorized active trip, no silent location collection, and no replay of obsolete coordinates after reconnect.

### 5.5 GPS and live tracking

- ESP32 simulator and backend telemetry authentication were verified in isolation.
- Mobile telemetry uses RTDB for high-frequency latest-location state and Socket.IO for authenticated pushed updates.
- Admin and student live maps consume initial REST snapshots plus bounded push/fallback behavior.
- Stale, unavailable, offline, revoked, and interrupted tracking states are represented explicitly.
- Physical GPS testing on the Moto G35 did not obtain a usable first fix in the approved stationary attempt. This is recorded as a limitation, not a fabricated pass. Wireless isolated staging is required before repeating physical GPS verification without continuous USB.

### 5.6 Notifications

- FCM infrastructure supports foreground, background, cold-start, tap navigation, preferences, opt-out, logout cleanup, and audience isolation.
- A dedicated non-production Firebase project was used for actual FCM testing; production Firebase was not used.
- The authoritative automatic arrival policy is a single five-minute reminder, evaluated only for reliable fresh telemetry, active trips, valid route progress, eligible upcoming/preferred stops, consent, and notification preferences.
- Duplicate prevention uses a deterministic student/trip/stop identity with durable alert records and retry-safe logic.
- Existing alerts inbox and unread-count behavior are preserved.
- Actual isolated FCM receipt and tap navigation were verified on the authorized test device. Sender acceptance and physical receipt were recorded separately.
- The approaching-bus trigger remains subject to final end-to-end release verification, especially with real mobile GPS and wireless staging.

## 6. Security and release safeguards

- No production data, production notifications, production GPS transmissions, or production deployment were used during the approved work.
- Demo, dedicated FCM test, and production configurations have distinct application/configuration boundaries.
- Debug-only network policies and emulator host mappings are not intended for release builds.
- Release signing safeguards reject debug signing for production configurations; no signing keys were generated or exposed.
- Historical credential exposure was documented for manual rotation; existing credentials were not printed, changed, or committed.
- Legacy shared ESP32 credentials require a controlled migration: register replacement device credentials, overlap only for a bounded migration window, revoke the shared credential, and monitor rejected submissions.
- Firebase rules, API authorization, driver pairing, RTDB telemetry, Socket.IO subscriptions, FCM audience selection, and logout/revocation behavior received focused security testing.
- Dependency remediation was applied only where approved and compatible. `cross-spawn` was patched; Group 1 upgraded Zod to 4.6.7; Group 2 upgraded React Router DOM to 7.18.8; Group 3A upgraded Firebase Admin SDK to 14.7.0 while retaining Node.js 22.18.0.
- The latest audit evidence reported a reduction from 59 to 52 total findings, with runtime findings reduced from 26 to 19. High-severity findings remained and require the next approved dependency group/review; do not interpret the audit as a release clearance.

## 7. Verification history and evidence

The following evidence was accumulated across the approved batches. Avoid double-counting tests when producing a new report:

- Baseline backend, admin, Flutter, emulator, Maestro, Playwright, and APK checks were run in earlier batches.
- Eight initial student Maestro flows passed, followed by focused profile/notification-preference continuation and later lifecycle checks.
- H.5.4 physical 30-minute background continuity retest passed: authentication, Route Details restoration, selected route, both Back steps, and no unexpected errors.
- H.5.5 checks covered Recents removal, persistent authentication, system Back/double-Back behavior, refresh/token behavior where testable, and manual logout.
- H.5.6 focused on first-load authorization timing and immediate All Routes access; the correction was accepted after repeated fresh sign-in attempts.
- H.6.1 isolated GPS simulator verification passed for registration, assignment, active trip, telemetry, freshness/stale handling, invalid credentials, and malformed telemetry.
- H.6.3 isolated and actual dedicated-project FCM verification passed for accepted sends, foreground/background/cold-start delivery, tap opening, preference/logout security. Physical receipt was documented separately.
- H.7.3.2A bounded fleet measurements covered 5/10/20/50 buses and confirmed zero Firestore operations for ordinary accepted mobile telemetry.
- H.7.3.2B bounded viewer-load measurements covered 50/100/250/500 viewers using the authenticated Socket.IO/RTDB architecture; emulator results are not a production capacity guarantee.
- H.7.4.1B preserved 39 passing regression results.
- H.7.4.1C reported 64 backend unit tests and 44 Firebase emulator tests for the Zod migration.
- H.7.4.1D reported 34 admin Vitest tests and 5 focused Playwright authentication/navigation tests for the React Router migration.
- H.7.4.1E reported 64 backend unit tests, 51 emulator tests, 3 simulator tests, and 4 TypeScript checks for Firebase Admin 14.7.0.
- The Driver APK was built and verified as an isolated ARM64 debug artifact with package ID `com.captaincampus.driver`; the Student and dedicated FCM APKs were separately archived and checksum-verified during their approved batches.

Test totals must be presented by suite and batch, with reused evidence clearly marked. Do not add all historical numbers into one artificial total.

## 8. Known limitations and release blockers

1. Physical mobile GPS first-fix verification remains pending. The previous stationary attempt failed to obtain a usable fix before the bounded authorization lease expired; the targeted correction prevents premature failure, but wireless isolated staging is still required for final physical proof.
2. H.7.3.5.5B wireless physical GPS verification is deferred until an isolated online staging environment is available.
3. Automatic approaching-bus notifications require final end-to-end verification with reliable physical/mobile telemetry and must remain bounded to the five-minute policy.
4. Firebase Spark quotas, RTDB bandwidth, concurrent connections, Render/backend bandwidth, and Socket.IO hosting limits require capacity monitoring. Emulator load results are estimates, not production guarantees.
5. Remaining dependency advisories require the approved next upgrade group. Do not perform broad or forced upgrades.
6. Legacy ESP32 shared-credential migration must be scheduled and executed manually with device-owner coordination.
7. Production release signing, production environment review, billing-free capacity validation, and deployment verification remain separate release activities.
8. No real production accounts, production FCM, real student data, or production GPS have been used or should be used during continuation testing.

## 9. Recommended next work sequence

### H.7.4.1F / Group 3B — Firebase Web SDK evaluation and upgrade

First inspect the current Firebase Web SDK version, official compatibility, advisories, Node/browser support, and migration notes. Request approval before changing it. Preserve auth persistence, token refresh, Firestore/RTDB, Storage, FCM, and Socket.IO behavior. Run focused admin, student, emulator, and notification regressions.

### H.7.4.1G — ExcelJS/unzipper and remaining development-tool remediation

Evaluate the compatible ExcelJS/unzipper solution, Vite/Vitest/tinypool findings, and any remaining development-only vulnerabilities. Do not force overrides or major upgrades without approval. Re-run report/export and admin test suites.

### H.7.4.2 — final release-readiness review

Recheck security rules, release signing guards, environment separation, credential-rotation checklist, permissions/privacy, dependency audit, storage, backup integrity, and documented physical-test limitations. Produce a release blocker matrix; do not deploy automatically.

### H.7.3.5.5B — wireless physical GPS verification

Only after isolated online staging is available: pair the Driver device wirelessly, use synthetic accounts, collect only the approved stationary/controlled location evidence, verify authorization, RTDB, Socket.IO, admin/student maps, adaptive intervals, trip end, and stop-after-end behavior. Keep precise coordinates out of reports.

### Later product work

- Finalize production-safe deployment preparation only after explicit approval.
- Complete controlled ESP32 credential migration.
- Reassess Spark/hosting capacity with measured fleet and viewer assumptions.
- Do not add mobile GPS sharing or notification behavior outside the approved architecture without a separate design review.

## 10. Operating rules for the next account

- Work only in `C:\projects\captain-campus` and preserve `D:\CaptainCampus_Backup`.
- Begin each batch with branch, Git status, disk-space, and running-process checks.
- Never expose secrets in output. Redact paths or filenames only when a filename itself is sensitive.
- Use isolated emulators, synthetic accounts, local backends, and dedicated test Firebase projects.
- Ask for approval before installing dependencies, upgrading major packages, accessing external Firebase resources, creating IAM resources, sending real FCM messages, collecting physical GPS, building/installing APKs, or deleting files.
- Do not use `npm audit fix --force`, `git clean`, `git reset`, destructive cleanup, production access, commits, pushes, or deployments unless separately approved.
- Avoid repeating accepted tests; run only focused regressions affected by the current change.
- Stop storage-intensive operations if C: approaches 2 GiB free.
- Report completed, failed, skipped, simulated, and physically verified evidence separately.

## 11. Copy-paste continuation prompt for another ChatGPT/Codex account

```text
You are continuing the Captain Campus project from the attached handoff document `docs/captain-campus-transfer-handoff.md`.

Work in C:\projects\captain-campus on branch fix/captain-campus-stabilization. Preserve all existing working-tree changes, D:\CaptainCampus_Backup, verified APKs, Firebase configurations, and the current security boundaries. Never expose credentials, tokens, environment values, signing keys, or private configuration contents.

First read the handoff document and inspect only the current Git status, branch, disk space, relevant modified files, running processes, and the last batch’s test artifacts. Do not repeat accepted tests or rebuild artifacts unnecessarily.

Continue with the next explicitly approved batch only. The recommended next step is H.7.4.1F / Dependency Group 3B: evaluate the Firebase Web SDK and remaining dependency findings against Node.js 22.18.0, official advisories, compatibility, licensing, and migration requirements. Do not upgrade it or any major dependency until I approve the exact package/version group.

Use isolated Firebase emulators, synthetic accounts, local backend fixtures, and the dedicated non-production FCM project only when required. Never access production Firebase, send production notifications, collect real GPS, deploy, commit, push, or generate signing keys.

For every proposed change:
1. State the exact files and risk.
2. Check disk space and dependency/cache availability.
3. Request approval if the action installs, upgrades, deletes, builds, installs an APK, accesses external cloud resources, sends FCM, or collects physical GPS.
4. Make the smallest secure change supported by evidence.
5. Add focused regression tests.
6. Run only affected type checks, unit tests, emulator tests, and UI tests.
7. Verify no production configuration was introduced.
8. Report passed, failed, skipped, simulated, and physical evidence separately.
9. Stop at the end of the approved batch and await approval for the next one.

Do not start H.7.4.2 or any later batch automatically.
```

## 12. Step-by-step prompt ideas for future batches

Use one prompt at a time and wait for the completion report before issuing the next:

1. **Dependency evaluation:** ask Codex to inspect official advisories and compatibility for one dependency group, without applying upgrades.
2. **Approved dependency patch:** approve only the named versions, require migration notes and focused regressions, and prohibit unrelated upgrades.
3. **Security regression:** ask for isolated rules/auth/pairing/telemetry/notification tests, with sanitized diagnostics and no production access.
4. **Physical-device verification:** specify the device ID, exact app/package, permitted interaction, data boundary, and an explicit stop condition.
5. **Storage preparation:** request read-only size estimates first; approve only named regenerable paths for deletion.
6. **Release readiness:** request a blocker matrix covering signing, secrets, rules, permissions, dependencies, quotas, backups, and physical-test evidence.

## 13. Prompt to generate a complete Codex process report

```text
Read `docs/captain-campus-transfer-handoff.md`, the current Git status, branch history, relevant batch reports, test outputs, and changed-file list. Generate a factual end-to-end Captain Campus development report without exposing credentials, tokens, passwords, environment values, signing keys, or private Firebase configuration.

Include:
- Executive summary and current completion status.
- Repository structure and technology stack.
- Implemented features by backend, admin, Student app, Driver app, GPS/RTDB/Socket.IO, notifications, reports, and security.
- Architecture decisions and why they were made.
- Chronological batch timeline from stabilization through the current dependency/security work.
- Changed files grouped by feature, without dumping secrets or generated files.
- Test evidence grouped by suite and batch; do not double-count reused results.
- Physical-device, emulator, simulator, and actual FCM evidence distinguished clearly.
- Dependency upgrades, vulnerability counts before/after, and remaining advisories.
- Backup, branch, APK/artifact, and workspace-integrity status.
- Storage and build constraints.
- Known limitations, release blockers, deferred requirements, and security risks.
- Exact recommended next steps with approval gates.

Mark every item as one of: implemented and verified, implemented but limited, simulated only, pending physical verification, deferred by approval, or release blocker. End with a concise approval request for the next batch only. Do not modify files or run production operations while generating the report.
```

## 14. Handoff checklist

- [ ] Copy this document to the new ChatGPT/Codex conversation.
- [ ] Confirm the new account can access `C:\projects\captain-campus`.
- [ ] Confirm the branch is `fix/captain-campus-stabilization`.
- [ ] Confirm `D:\CaptainCampus_Backup` is still available.
- [ ] Attach or reference the latest batch reports and test artifacts without attaching secrets.
- [ ] Start with the continuation prompt in Section 11.
- [ ] Approve only one batch or dependency group at a time.
