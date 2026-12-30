# Zario release audit

This is the working checklist for both repositories. A controlled pilot can use staff-assisted plan activation and manual campaign launches. Public self-service checkout and automatic campaign sends have separate acceptance checks below.

## P0 — Before a pilot deployment

- [x] Stop tenant self-confirmation of unverified subscription payments in production. The production UI explains how to arrange an upgrade, and the billing service rejects both demo checkout operations. Platform administrators retain their separate plan management route.
- [x] Label a campaign's planned date as a manual launch date. The scheduler currently processes booking reminders and follow-ups. Existing planned campaigns show that manual launch is required.
- [x] Ignore backend `.env` variants while retaining the tracked example. Both repositories track `.env.example`.
- [x] Pass the complete local backend suite against disposable MongoDB instances. The final run passed all 379 tests across 19 suites. Auth email uses a stub, and the customer suite waits for the unique phone index.
- [x] Pass the local frontend TypeScript check and Webpack production build. Lint completed with two warnings and zero errors.
- [x] Verify the backend workflow on a clean Node 22 runner. GitHub Actions passed fresh `npm ci`, 395 tests across 22 suites and a real backup/restore drill using disposable local MongoDB instances for `e3dd38a`. See [Backend QA](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/52810050900).
- [x] Verify a clean production build on the deployment runner. GitHub Actions passed fresh `npm ci`, lint (zero errors, two warnings), the standard production build with 34 pages, and six HTTP verification-route regressions for `feae61d`. See [Frontend QA](https://github.com/itsfarrukhali/wa-automation-client/actions/runs/52806711797).
- [x] Verify signed-in staging application smoke: 26 passed, zero failures. Frontend login/refresh/logout, cookie flags, matching backend/proxy identity, inbox/customer/booking/service/campaign reads, onboarding response and platform-admin guard passed. The user manually verified the dedicated QA account; real email delivery is not included. Two WhatsApp checks were explicitly skipped.
- [x] Verify owner/staff API restrictions on staging: 12 live role/lifecycle checks passed, including staff reads, owner/admin-only denials and revoked access after deactivation. The temporary synthetic staff account was deactivated and its test sessions logged out.
- [ ] Complete remaining end-to-end staging acceptance: actual email-link activation/delivery, onboarding, isolation across two businesses, browser reloads and expired sessions. Owner application smoke and owner/staff API restrictions passed separately above.
- [ ] Connect a staging WhatsApp number and verify inbound text, regular replies, approved templates, delivery/read/failed receipts and opt-out. Confirm mobile and desktop updates, duplicate receipt handling, and event recovery after a backend restart.
- [x] Validate staging API origin, CORS, MongoDB/Redis readiness and frontend proxy. The isolated staging Blueprint uses Free plans. Explicit database selection and insert-only category/city startup initialization fixed fresh-database signup. A real local backup/restore drill also passed in Node 22 CI.
- [ ] Finish operational acceptance: durable hosted backups/retention, an approved hosted recovery target, monitoring, cold-start measurements, scheduler/restart recovery and live webhook acceptance. Local disposable recovery is not proof of hosted disaster recovery.

## P1 — Before broad launch

- [ ] Verify the full browser workflow for inbox, saved replies, assignments, notes, macros, automations, labels and segments. Exercise filtering, staff restrictions and a narrow/mobile viewport.
- [x] Verify the signed-in local campaign report, linked inbox conversation, booked customer details, missing-cost ROI state, cost form, and issued-refund form. Forms were opened and cancelled. Synthetic API tests cover financial mutations and recalculation.
- [ ] Run a staging browser workflow from audience preview through message receipts, linked reply, booking lifecycle, installment payment, issued refund and ROI. Use a disposable booking and authorized test recipient. Confirm an unchanged report after duplicate callbacks.
- [ ] Implement and test real campaign scheduling if it is included in the launch. Persist the reviewed audience and send mode for scheduled sends, recheck eligibility and quota at execution, and verify safe recovery after a restart. Check time zones, edits, cancellations and simultaneous worker runs before exposing automatic sends.
- [ ] Finish self-service billing once a payment provider and sandbox credentials are available. Verify provider confirmation, renewal, cancellation, expiry and plan limits. For a staff-assisted pilot, verify platform-admin activation and expiry.
- [ ] Verify live Meta onboarding with the intended business accounts. Confirm whether the launch needs Embedded Signup or app review. Record workable connection and recovery steps for pilot businesses.

## P2 — Product finishing

- [ ] Standardize remaining native dropdowns with the existing shadcn/Radix control. Remaining screens include onboarding, customer and booking forms, automations, and settings. Verify keyboard operation and required-field validation.
- [ ] Check responsive layouts, empty/error states and keyboard navigation across the dashboard. Add repeatable browser smoke checks for the release-critical paths. Local lint reports zero errors and two warnings in onboarding and the TanStack table wrapper.
- [ ] Update the original production checklist and support runbooks with verified staging results, rollback steps, and the approved launch scope. The older percentage estimates are not release evidence.

## Release verification

As of 2026-12-30, application smoke passed against the isolated Render staging deployment: **26 passed, zero failures, two WhatsApp checks explicitly skipped**. Registration succeeded after explicit database selection and reference-data initialization. The user manually verified the QA account in Atlas because email transport is blocked on Free hosting. Full email verification, onboarding, two-business isolation and WhatsApp acceptance remain open.

| Resource | Verified reference |
| --- | --- |
| Workspace | Build with Farrukh, `tea-cspq64t6l47c73fen6u0`, confirmed by user |
| Staging API | [URL](https://zario-staging-api-el8p.onrender.com), `srv-dcqjtf3l550s73c2if80`, app commit `e3dd38a`, live deploy `dep-dcqkj6ec6qcc73ajo310` |
| Staging frontend | [URL](https://zario-staging-web-el8p.onrender.com), `srv-dcqjtfjl550s73c2igrg`, commit `feae61d`, live deploy `dep-dcqka0rl550s73c3ms1g` |
| Staging Redis | Separate Free instance `red-dcqjtcbl550s73c2i8ag`, staging key prefix |
| Blueprint | `exs-dcqjms942hec73bv6410`, `render.staging.yaml`, manually synced, service auto-deploys off |
| Production backend, unchanged | `srv-d92vgtlaeets73apr39g`, branch `main`, commit `711e3e8`, known live deploy `dep-dc37reg473hc73fd5o80`, Free plan |

Both repositories use `release/node22-qa`. Staging pins Node 22.24.0. Clean backend CI for `e3dd38a` passed 395 tests/22 suites and the actual disposable backup/restore drill. Clean frontend CI for `feae61d` passed lint (zero errors/two warnings), the standard production build (34 pages), and six HTTP route tests. Run links are in the checked items above. Local typecheck passed after regenerating stale Next route types. No browser automation was used.

The first staging URI selected default `test`, which the restricted user correctly rejected. `MONGODB_DB_NAME=zario_staging` now selects the intended database without broadening permissions. Startup inserts missing supported categories and cities before listening, while preserving disabled/customized reference rows. Maintenance scripts honor the same explicit database. Tests cover database selection, reference initialization, preservation, signup validation and sanitized errors.

Signup originally redirected to missing `/verify-email`; the only page was a path-token route under the guest-only layout and did not consume the emailed query token. The corrected waiting, query-token and legacy path-token routes sit outside that layout. Email links render an explicit **Confirm email** action, and frontend HTTP regressions cover anonymous/unverified/verified session hints and redirects. The deployed public smoke now checks both verification URLs.

Logs showed Gmail SMTP connection timeout. Render Free blocks outbound SMTP ports ([official documentation](https://render.com/docs/free#other-limitations)). The user chose manual verification only for the staging QA account and deferred email transport integration. No verification bypass was added to application code. This is not evidence that email delivery or real token activation works on hosted staging.

Application-only smoke performs login/refresh/logout through the frontend proxy, validates cookie flags, and compares the authenticated backend/proxy user identity. It checks inbox/customer/booking/service/campaign list payloads, onboarding status and the platform-admin guard. The owner role passed; incomplete onboarding was reported as pending. WhatsApp connection/templates were deliberately skipped and must be tested separately. Temporary smoke sessions were logged out.

The first supplied credentials returned 401; after the user corrected the ignored local file, all 26 application checks passed. Credentials are not logged or committed. Use `node --env-file=.env.staging scripts/smoke-production.js --staging --app-only` on Node 22 to repeat. Omit `--app-only` for provider-inclusive smoke once WhatsApp is configured. The GitHub staging workflow requires explicit URL variables and separate `STAGING_SMOKE_EMAIL`/`STAGING_SMOKE_PASSWORD` secrets; dispatch requires the workflow to exist on the default branch.

Live staff testing found missing nested plan limits/usage on newly registered businesses, incorrectly reporting zero allowed staff. Defaults now hydrate from the existing plan catalog without changing the plan, payment status or trial/expiry metadata, and preserve explicit custom/zero limits. Regressions cover new defaults, legacy missing fields, free quota enforcement and preserved explicit restrictions. After CI and staging deployment, 12 live checks passed using one synthetic staff account: creation/login, same-business identity, inbox/customer/booking reads, denials for campaigns/staff management/WhatsApp settings/assignees/platform admin, deactivation and rejection of its old access token. The synthetic user remains inactive as expected for the soft-delete API; no external email or WhatsApp message was sent by these staff checks.

The next operational check was also completed: actual `mongodump`/`mongorestore` recovered two synthetic customers and two bookings into a second disposable local MongoDB instance. ObjectId, Date, Decimal128 and a unique index survived, a stale target row was removed, and an unrelated database stayed unchanged. The pinned/checksum-verified tools drill also passed in clean CI. See [BACKUP_RESTORE_RUNBOOK.md](./BACKUP_RESTORE_RUNBOOK.md). Durable hosted backups, hosted recovery, retention and measured recovery objectives remain pending.

Run `npm test` for backend suites against disposable local MongoDB. `MONGOMS_SYSTEM_BINARY` can select a verified binary on Windows; the earlier extraction was truncated. The optional `ZARIO_TEST_MONGODB_URI` mode is only for an explicitly authorized dedicated test host. Run frontend lint, typecheck, build and `npm run test:smoke`; the latter starts the production Node server and uses HTTP requests, not a browser.

For manual browser acceptance, use [STAGING_MANUAL_QA.md](./STAGING_MANUAL_QA.md). The older Vercel preview required SSO; acceptance now uses the isolated Render frontend. Free web services cannot receive private-network requests, so its API origin uses public HTTPS. The last API deploy before database selection (`9e3ae24`) failed category queries, and the old frontend (`9e9392d`) lacked the verification waiting route; neither should be called a fully accepted staging rollback baseline.

Before production release, record both accepted commit/deploy IDs, a verified durable backup, and completed staging results. A code rollback does not undo database changes, messages or external writes. Keep production untouched until its release acceptance is complete.
