# Remaining operational acceptance — current handoff

Email delivery and a real WhatsApp connection are deliberately deferred by the owner. They are not counted as passed here. Free service plans, production and application business data remain unchanged.

## Completed engineering

- A durable, unique scheduler dispatch identity protects each business/booking/type/scheduled-time combination, including concurrent manual/worker calls. Provider acceptance is persisted before booking bookkeeping. Restart reconciliation does not blindly send again. An expired in-flight claim or uncertain network/5xx result requires human review instead of an automatic retry.
- Actual disposable-process SIGKILL tests cover provider acceptance before the response can be stored and acceptance stored before booking bookkeeping. The provider is a controlled test implementation, not real Meta; exactly-once external delivery is not promised.
- Inbound messages record whether local effects remain pending. A provider replay can finish conversation/customer/opt-out state after a crash without re-running a potentially already-sent automation. A real SIGKILL regression covers STOP persisted immediately before the process dies. Legacy duplicates retain their prior behavior.
- Tenant-readable scheduler status no longer includes global business details or raw provider error messages.
- MongoDB maintenance commands use temporary protected configuration files rather than credentials in process arguments. Raw database-tool output is suppressed. An explicit database is required.
- Source/recovery URI database scope and TLS validation are checked before even the snapshot connection. The local environment files had broad Windows Users/Authenticated Users grants; those grants were removed from the four known environment files and native ACL verification confirmed only the developer, SYSTEM and Administrators retain access. Existing application credential values were unchanged; the unused setup key was replaced after protection was verified.
- `backup:hosted` encrypts archives with AES-256-GCM before upload, downloads/verifies the uploaded bytes, then prunes only generated expired backups under `zario/staging/` while keeping the newly verified object. Retention defaults to 14 days (allowed range 7–90). It refuses unapproved/private-unconfirmed storage or insecure endpoints.
- `recover:hosted` authenticates/decrypts before restoring and only targets an explicitly approved, empty `zario_staging_recovery` database. It does not offer `--drop` or overwrite an occupied target.
- `test:hosted-recovery` compares a stable staging snapshot with recovered BSON hashes, collection counts and index definitions; failures suppress raw data/errors. A quiescent staging window is required because this logical dump does not establish a cross-collection point-in-time snapshot during active writes.

The vault uses the official S3-compatible SDK as a maintenance/dev dependency. Run maintenance from a full `npm ci` environment with MongoDB Database Tools; the Render app installation intentionally omits it. No backup is stored in GitHub or published anywhere.

## Actual hosted backup/recovery: blocked on external access

There is no restricted staging backup URI, approved private bucket credentials or approved empty recovery target available in the local operations configuration. The `.env` database URI is not silently reused. Both existing application GitHub repositories are public and are not accepted as database-backup destinations.

When the owner returns:

1. Choose/confirm an existing private S3-compatible bucket and a narrowly scoped storage user for `zario/staging/`. Do not buy/upgrade anything implicitly. A random encryption key was generated only in ignored `.env.operations`, never printed or uploaded. Its Windows ACL was restricted to the current user, SYSTEM and Administrators. Save that key separately in a password manager before the first backup, retain keys needed for older backups, and do not overwrite/regenerate it casually.
2. Create a source account with read access only to `zario_staging` and a separate recovery account with readWrite only on a new empty `zario_staging_recovery` database. Do not use production/admin credentials. The target URI/database must be explicitly approved.
3. Fill the empty fields in the prepared, ignored `backend/.env.operations` locally; `docs/operations-env.example` lists the names. Do not overwrite the generated key. Never paste URI/password/key values into chat. Confirm the private bucket and target flags only after their settings are checked. Linux maintenance uses 0700/0600 temp permissions; on Windows verify the profile/temp ACL as well.
4. On Node 22 with Database Tools on PATH, run `node --env-file=.env.operations scripts/hosted-recovery-drill.js`. It requires an empty target, uploads an encrypted backup, downloads it, restores to the separate target and compares against the unchanged source. Only a successful actual run can close hosted recovery acceptance.
5. After the first accepted hosted drill, enable the approved daily backup job and verify a real retention deletion plus a restore of a retained object. `.github/workflows/hosted-backup.yml` is prepared with a disabled `BACKUP_ENABLED` gate and an `operations` environment; its schedule requires the file on the default branch and approved storage secrets/variables. It never uploads database artifacts to GitHub. No schedule is currently enabled, and no hosted backup or hosted recovery is claimed.

## External monitor/alert delivery: accepted for GitHub Issues

`D:/zario/operations-monitor/` contains a small secret-free hourly GitHub monitor, incident deduplication/recovery and six passing local tests. Only coarse public staging health is included; no database backups, customer records or credentials are part of it. Failure/recovery drill modes do not call application endpoints. It only manages its own bot-created incidents, so an unrelated public issue cannot suppress a real alert.

The owner explicitly approved public `itsfarrukhali/zario-status-monitor` publication after the earlier automatic-review rejection. Only five reviewed files were committed in source `23f6f13`; the publication scan excluded credentials/customer data and allowed only the two intentional public staging URL matches from local configuration. No environment files, archives or database records were published. No production deployment or hosting-plan change was made.

- Repository: [zario-status-monitor](https://github.com/itsfarrukhali/zario-status-monitor), public, main branch, no stored application secrets; workflows use the short-lived repository-scoped job token.
- Synthetic failure [52984475650](https://github.com/itsfarrukhali/zario-status-monitor/actions/runs/52984475650) passed and opened bot-authored [issue #1](https://github.com/itsfarrukhali/zario-status-monitor/issues/1). Synthetic recovery [52984548221](https://github.com/itsfarrukhali/zario-status-monitor/actions/runs/52984548221) passed and closed the same issue, preserving its recovery evidence. These drills did not interrupt the application.
- Real hosted check [52984602778](https://github.com/itsfarrukhali/zario-status-monitor/actions/runs/52984602778) passed at 2026-12-31 14:48:33 UTC: API readiness including connected MongoDB/Redis, frontend HTTP 200, no open bot incidents. All six regression tests passed on each hosted run.
- `MONITOR_ENABLED=true` was read back and the workflow is active. Cron is minute 37 every hour UTC; automatic scheduled execution has not yet been observed. Hourly checks permit Free-service idle behavior rather than keeping it awake continuously. This test is not a cold-start measurement.

GitHub incident delivery is the accepted external channel; email/SMS/push notification receipt was not tested or claimed. Scheduled Actions are best effort, not an uptime SLA. No paid/custom runner or hosting upgrade was configured. See [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) and [workflow schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule).

## Idle cold-start attempt: inconclusive, not passed

On 2026-12-31, only the two dedicated QA accounts' sessions were revoked to reduce browser polling. Passwords/data were unchanged; those accounts need to sign in again. No application probes or deploys were initiated by the agent during the 17-minute observation window (12:30:00–12:47:01 UTC).

The same process remained alive: baseline uptime 587s, first post-window uptime 1617s. First request took 1049ms, readiness 234ms and the subsequent warm request 217ms. Background traffic was still visible in Render logs. This is an actual measurement attempt but not proof of an idle cold start, so the item remains open. A retry needs a genuinely quiet window with all staging pages/pollers closed, and unchanged deployment history. Do not relabel a warm request or a manual redeploy as an idle cold-start result. [Render Free idle behavior](https://render.com/docs/free#spinning-down-on-idle).

## Release boundary

Application recovery release `d15a8d8` is live on staging as `dep-dcr50sjl550s73e58pa0`: clean Node 22 CI passed 443 tests/25 suites and the real encrypted local recovery drill. Post-deploy smoke passed five operational and 26 signed-in checks, with zero failures, successful session cleanup and two explicitly skipped provider checks. Later maintenance-only guard revision `e29da99` adds pre-connection TLS/database validation; its clean CI also passed. These CLI safeguards do not require an application redeploy. [Application CI](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/52968246564), [maintenance CI](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/52969083085).

Graceful hosted shutdown/replacement was previously accepted. New crash tests use local disposable MongoDB and a simulated provider. Live Meta hard-kill/receipt behavior remains part of the real-WhatsApp exception until a connected staging recipient/provider exists. Usage-counter reconciliation after a crash is not claimed as transactional across message, booking and business documents. Operator review remains necessary for ambiguous sends; real provider reconciliation cannot be invented.
