# Operational readiness and restart recovery

The subsequent crash/replay and encrypted-backup preparation release is documented in [OPERATIONAL_ACCEPTANCE.md](./OPERATIONAL_ACCEPTANCE.md). Source `d15a8d8` is live as `dep-dcr50sjl550s73e58pa0`; it passed clean Node 22 CI (443 tests/25 suites and the real encrypted local recovery drill). Free plans and the disabled notification worker remain unchanged. The earlier graceful-shutdown evidence below is retained as historical evidence; it does not close the remaining external-access items.

## Release scope

The accepted login/session browser checks are recorded separately in RELEASE_AUDIT. The next independent P0 task is server shutdown/restart handling and readiness verification. Live WhatsApp acceptance remains pending because no separate staging connection has been configured. Do not move the shared production/testing number just to pass this checklist.

Hosting preference reaffirmed by the project owner: keep Free resources while development continues; consider an affordable hosting plan and domain when the product is ready. No paid upgrade or domain order is authorized by this runbook. The pending direct-Node start-command change retains the existing Free plan and does not add resources or costs.

## Health and monitoring

- `/api/health` is liveness: the HTTP process responds and returns process uptime. It is not proof that databases or WhatsApp work.
- `/api/ready` is readiness: MongoDB must be connected and configured Redis must answer. Its Redis probe is bounded to two seconds. It returns HTTP 503 while draining or if a required dependency is unavailable; it exposes status labels rather than dependency errors/addresses.
- The staging API's Render HTTP health-check path is `/api/ready`. `npm run smoke:staging:operations` records three health/readiness latency/uptime observations, verifies the frontend proxy guard and verifies that notification processing remains disabled. It uses only confirmed staging URLs and cleans up its QA login. Reports stay under ignored `node_modules/.cache/`.
- These point-in-time probes and Render's existing health check are not a configured external alert service. External alert delivery, recipient/channel selection and an intentional idle cold-start measurement remain separate acceptance items. No recurring keep-alive pinger or paid resource was added.

## Shutdown behavior

On SIGTERM/SIGINT the server marks itself draining, closes its HTTP listener, cancels both worker timers and waits for the in-progress worker run. SSE connections are ended so clients can reconnect. HTTP requests and the active worker retain access to MongoDB/Redis until they finish. Cleanup then closes Redis/MongoDB and flushes telemetry. Repeated signals share one cleanup operation.

The application deadline is 25 seconds. Successful cleanup logs `shutdown_complete` and exits 0. A failed cleanup or exceeded deadline logs `shutdown_failed` with a safe reason, closes remaining HTTP connections and exits 1. That failure requires investigation; it is not counted as successful job delivery. Readiness is false immediately when draining begins, including when shutdown overlaps an in-flight Redis probe.

Render documents SIGTERM before forced termination and a default 30-second shutdown delay; the application deadline leaves a margin. Check the actual hosting configuration if moving to another platform. Sources: [Render deployments](https://render.com/docs/deploys#graceful-shutdown), [Render health checks](https://render.com/docs/health-checks).

## Scheduler recovery boundaries

- Local lifecycle regressions cover startup cancellation, no overlapping run in a process, waiting for active work, restart without duplicate timers, recovery after run failure and disabled-worker behavior.
- Disposable MongoDB regressions cover competing-instance lease acquisition, acquisition after an abandoned lease expires, a former owner being unable to release a replacement lease, and not re-sending a successfully persisted reminder on the next run. WhatsApp transport is stubbed; no real messages are sent.
- This is not an exactly-once delivery guarantee. A provider accepting a send immediately before a hard kill/database failure remains ambiguous. Per-message durable claims, lease renewal for long runs, external reconciliation and live receipt/webhook restart recovery are not established by these tests and remain release work.
- Keep `ENABLE_SCHEDULER_WORKER=false` on staging until authorized recipients and provider routing are configured. Do not call `/scheduler/run` without `dryRun` during operational checks.

## Verification procedure

1. Require clean Node 22 CI for the intended app commit before deployment.
2. Confirm the existing isolated staging service/workspace and keep its Free plan, notification flag and database credentials unchanged.
3. Deploy through the existing service with auto-deploy off. Wait for that exact deploy to be live; a queued trigger is not success.
4. Run `npm run smoke:staging:operations` followed by the signed-in application smoke. Confirm MongoDB/Redis readiness and that sessions are cleaned up.
5. Perform one controlled replacement of an instance running the new handler, using the same or a newer CI-verified app revision. Observe its `shutdown_started` and `shutdown_complete` logs and verify the replacement's readiness and application reads. Keep this bounded to the release drill, not a recurring restart.
6. Record deploy IDs, CI link, probe observations and any error. If shutdown failure appears, investigate before accepting the drill.

## Frozen pilot operational acceptance — complete

Actual encrypted B2 backup and recovery on a separate Atlas Free cluster passed, matching 19 collections, 313 documents and 141 indexes. The daily 03:23 UTC backup timer is enabled in the independent operations repo; actual hosted [run 53048966133](https://github.com/itsfarrukhali/zario-status-monitor/actions/runs/53048966133) passed and closed the real failed-job incident automatically. Synthetic failure/recovery alerts also passed. Its main-only secret environment contains restricted backup credentials and no recovery/production credential. The old application-repo backup workflow remains disabled to avoid duplicate execution or a production deployment.

The genuine 17-minute idle test passed on 2026-12-31: zero external HTTP requests, natural shutdown after 15 minutes, first request 43,246ms, readiness 217ms and warm request 215ms, with MongoDB/Redis connected. Deployment and Free plan stayed unchanged. Hourly availability monitoring was restored; both enable flags are true and no bot incident remains open. Natural retention aging and future timer execution are operating observations, not newly added frozen-scope tasks. Email delivery and real WhatsApp/webhook/provider acceptance stay explicitly deferred; optional P1/P2 work stays outside this pilot boundary. See [OPERATIONAL_ACCEPTANCE.md](./OPERATIONAL_ACCEPTANCE.md) and [BACKUP_RESTORE_RUNBOOK.md](./BACKUP_RESTORE_RUNBOOK.md) for evidence and limits. No paid resources or production changes were made.

## Current regression evidence (2026-12-31)

Clean Ubuntu/Node 22 CI for `97e7c4d` passed 431 tests across 24 suites and the real disposable backup/restore drill: [CI run](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/52962043104). This includes 16 lifecycle/readiness/worker regressions, three new database lease/repeat-run regressions and a real `server.js` process test that verifies both SIGTERM and SIGINT, starts a replacement against the same disposable database and checks a sentinel record survived. Real POSIX signal testing runs in Linux CI; Windows intentionally skips that one process test rather than reporting forced Windows termination as graceful shutdown.

The initial staging rollout of `32d5f67` (`dep-dcr4bcbtqb8s738cdr0g`) became live and passed all five operational smoke checks with successful session cleanup. Its three readiness requests took 220/218/226ms from the test host; initial measured process uptime was about 92 seconds, so this is warm-request evidence, not an idle cold-start claim.

The replacement `97e7c4d` (`dep-dcr4cn2vcj2c73a8vv40`) is live. All five operational checks passed again, with three readiness observations of 215/227/216ms, followed by 26 signed-in application checks passing (zero failures; two provider checks explicitly skipped). QA sessions were logged out. The worker remains disabled and idle. Production and service plans are unchanged.

The earlier npm-started instance had no `shutdown_started`/`shutdown_complete` marker in the available Render logs. That absence alone did not establish its cause. The approved direct-Node command removes the wrapper from signal delivery; the subsequent hosted drill below positively observed both markers.

### Reviewed Free start-command change

- Source commit: `3d7596f`; Blueprint `exs-dcqjms942hec73bv6410`, sync `exe-dcr4ern40ujc73e8l0lg`.
- [Reviewed Render plan](https://dashboard.render.com/blueprint/exs-dcqjms942hec73bv6410/sync/exe-dcr4ern40ujc73e8l0lg).
- Exactly one action: staging API `UpdateStartCommand`, from `npm start` to `exec node --import ./instrument.js server.js`.
- No added/deleted resources, plan changes, environment-variable changes, required manual secrets or production changes.
- The project owner explicitly approved applying/testing this change on the existing Free plan. The service API confirms the direct-Node command with `plan=free`. Blueprint-triggered deploy `dep-dcr4fq6c6qcc738efesg` became live using source `6777869` (later changes from the reviewed source are docs only), and all five operational probes passed. The exact source also passed clean Node 22 CI: [run](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/52963121596).
- The controlled same-source replacement `dep-dcr4gnjtqb8s738croig` became live at 2026-12-31 12:20:37.924 UTC. Its retiring direct-started instance (`srv-dcqjtf3l550s73c2if80-tp4lj`) logged SIGTERM `shutdown_started` at 12:20:37.165 UTC and `shutdown_complete` at 12:20:37.213 UTC: about 48ms. No `shutdown_failed` marker was observed in that drill. This verifies graceful shutdown for the observed staging instance with notifications disabled, not loaded live-message delivery or hard-kill reconciliation.
- Final replacement smoke passed all five operational checks and all 26 signed-in application checks (zero failures; two provider checks explicitly skipped). The final warm readiness samples were 235/224/224ms, sessions were cleaned up, and the notification worker stayed disabled. Both services retain their existing Free plans; production is unchanged.
