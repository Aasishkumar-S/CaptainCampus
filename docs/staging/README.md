# Captain Campus staging registration worksheet

Local preparation only. The proposed names are not proof of reservation. Keep the pilot disabled until the project owner verifies the assigned identities. Never select an existing environment when a name is unavailable. Changes to these pins need explicit review across Admin, backend, Gradle, Dart and the templates.

## Console handoff for the owner after approval

1. Create a dedicated Spark project with ID `captain-campus-staging`. Disable Analytics. Keep billing and Storage off. Register the Web app `Captain Campus Admin Staging` and Android applications `com.captaincampus.student.staging` and `com.captaincampus.driver.staging`. Record the same numeric project number across the three registrations. Review the two distinct Android app IDs, Web app ID, package restrictions and approved certificate fingerprints privately.
2. Enable Email/Password only. Authorize the Admin host `captain-campus-staging.vercel.app` and the staging Auth handler `captain-campus-staging.firebaseapp.com`. Keep synthetic users in the reserved `example.test` domain. Pre-provision one admin, one driver and two students. A Firebase Auth signup alone does not grant access. Use matching server-managed `users/{uid}` profiles with email, userId, role (admin, driver or student), active status and boolean pilot=true. Never expose a public route to grant this flag. Bind driver accounts and trip assignments using the existing pairing flow. Verify installation ownership and revocation. Use one mobile-tracked bus. No legacy credentials or real campus records.
3. Create Firestore Standard `(default)` in production rules mode, preferably `asia-south1`. Create RTDB in locked mode, Singapore `asia-southeast1`. The assumed instance URL is `https://captain-campus-staging-default-rtdb.asia-southeast1.firebasedatabase.app`. Verify the exact assigned URL. Keep access closed until approved for the staging-only configuration in `firebase/firebase.staging.json`, including all 14 Firestore composite indexes. Confirm all indexes ready. Do not use the default deployment alias. The Admin SDK bypasses rules, so API authorization remains mandatory.
4. Review the dedicated server identity `campus-pilot@captain-campus-staging.iam.gserviceaccount.com` and least privilege for Auth, Firestore and RTDB. Keep FCM sending permissions absent. The current server adapter requires an approved isolated mounted file with matching project and service account. A keyless Render identity path still needs approval and engineering. Never reuse production keys. Resolve historical exposure privately before any connection.
5. Verify ownership and TLS for `https://captain-campus-staging.vercel.app` and `https://captain-campus-staging-api.onrender.com`. Configure the latter as the only trusted TLS ingress, retain the original Host and overwrite forwarded protocol headers. Restrict direct ingress. Health path is `/api/v1/health`. Use secure WebSocket transport on the same API host at `/socket.io/`. Disable automatic redirects and verify deployed SPA refresh, origin rejection, TLS, CSP and socket upgrade before enabling a pilot.

## Configuration templates

Keep registration values outside tracked examples. The public project identity guard checks structure and agreement. Final verification of the issued project number, exact client registrations and restricted client keys still requires Console evidence.

- [Backend](backend.env.example) requires a separate staging service and a single instance. Leave all default credentials, inline credentials, emulator and mixed-project configuration unset. The service account path is a protected server-side mount. Never put server material in Vite, Gradle or Dart configuration.
- [Admin](admin.env.example) requires Vite mode staging and the precise approved browser origin. Supply only the staging Web app's client registration. Verify the hosting workspace root and CSP before publication.
- [Mobile](android.defines.example.json) is a template for two independent local configurations. Staging requires both the Gradle property `campusStaging=true` and the `CAPTAIN_CAMPUS_ENV=staging` Dart define, Android staging flavor and debug variant. The Student native provider also needs its single-client registration at `apps/student_app/android/app/src/stagingDebug/google-services.json`. The Driver uses explicit options. Keep local emulators, ADB reverse, FCM test and GPS collection disabled. Do not reuse any existing application ID. Validate merged manifests, network security, dex resources and signing fingerprints in a separately approved build.
- [Disabled control sample](pilot.disabled.example.json) describes `stagingControl/pilot`. Only a trusted server/operator may maintain this record. Do not activate the example or reuse zero estimates. Times are integer Unix milliseconds. Every measurement is required. Report aggregate usage and projected end-of-window consumption including other workspace traffic and monitoring overhead. Keep the cumulative push counter unchanged when updating measurements.

## Single-process pilot

The control reader polls every 10 seconds and refuses missing, malformed, disabled, future, expired or older-than-120-second leases. No external collector is supplied. A separate approved source of reliable measurements is mandatory. Account for provider reporting delay, rejected traffic, direct Firebase connections, background workers, REST data, exports and network overhead. The local byte accounting reserves a fixed allowance per HTTP operation and estimates socket payloads. Provider totals are authoritative.

| Metric | Unit / window | Stop at measured or projected |
|---|---|---:|
| reads | Firestore reads/day | 35,000 |
| writes | Firestore writes/day | 14,000 |
| firestoreBytes | stored bytes | 751,619,276 |
| connections | simultaneous RTDB connections | 70 |
| databaseBytes | RTDB stored bytes | 700,000,000 |
| downloads | RTDB monthly bytes | 7,000,000,000 |
| outbound | Render workspace monthly bytes | 3,500,000,000 |

Confirm actual plan headroom and reduce thresholds before operating if the available allowance is smaller. Review usage when projected consumption reaches half the assigned quota. Additional local bounds include 600 admissions, 10 MB reserved bytes and 30 minutes from first admission, 384 MiB sustained RSS for two minutes and 0.08 CPU cores sustained for five minutes. The gate latches locally and attempts to persist the stop. The operator must acknowledge the incident, verify the control is off, reconcile usage and restart only after approval. A restart resets process counters. Never run multiple replicas.

On stop, deny regular API access and tracking renewals, disconnect viewers and stop background feeds. Preserve authenticated trip end, emergency stop and notification-device removal. Local sign-out must still work. Let leases expire when offline. A 25-second coordinate-free renewal must never extend a stale location or trigger an alert. Verify the first fix, offline expiry, stops and permission loss using the new authorized staging artifact in a later phase.

Both server push paths default to disabled. Later approval would require explicit sender permission, a current lease with permitPush, consent, exactly one approved student, installation and registration digest, and a transactionally reserved attempt. At most three attempts are allowed per maintained control record. Rotation, logout or rebinding requires renewed approval. No value identifying a recipient belongs in these templates.

## Recovery and release gates

Keep the verified scoped checkpoint separate from the existing backup. Before remote work, compare the backup to the source inventory on an isolated volume, verify required history, uncommitted changes and external artifacts, and test a clean restore. Verify the release candidate manifest, signatures and rollback hashes. Disable the pilot and both sharing and sending, preserve safety routes, verify lease expiry and revoke pilot sessions before rollback. Restore only the previously verified staging artifact or keep services closed. Do not restore an older permissive ruleset.

The remaining high Web SDK findings require an approved remediation or restricted time-limited exception and final artifact inspection. The local browser graph excludes the two affected Node transports, but Node-side Web SDK tests can still load them. Confirm staging domains, restore evidence, monitoring, role provisioning and APK identities before entry. No physical testing, live FCM, signing work or deployment is authorized by this worksheet.
