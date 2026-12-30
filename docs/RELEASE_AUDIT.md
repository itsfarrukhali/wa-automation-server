# Zario release audit

This is the working checklist for both repositories. A controlled pilot can use staff-assisted plan activation and manual campaign launches. Public self-service checkout and automatic campaign sends have separate acceptance checks below.

## P0 — Before a pilot deployment

- [x] Stop tenant self-confirmation of unverified subscription payments in production. The production UI explains how to arrange an upgrade, and the billing service rejects both demo checkout operations. Platform administrators retain their separate plan management route.
- [x] Label a campaign's planned date as a manual launch date. The scheduler currently processes booking reminders and follow-ups. Existing planned campaigns show that manual launch is required.
- [x] Ignore backend `.env` variants while retaining the tracked example. Both repositories track `.env.example`.
- [x] Pass the complete local backend suite against disposable MongoDB instances. The final run passed all 379 tests across 19 suites. Auth email uses a stub, and the customer suite waits for the unique phone index.
- [x] Pass the local frontend TypeScript check and Webpack production build. Lint completed with two warnings and zero errors.
- [x] Verify the backend workflow on a clean Node 22 runner. GitHub Actions passed fresh `npm ci` and all 383 tests across 20 suites for code commit `2c68dae`. This includes four smoke-runner regressions. See [Backend QA](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/52735630291). Local Windows tests can use the complete cached MongoDB binary; the earlier `spawn EFTYPE` came from a truncated extraction.
- [x] Verify a clean production build on the deployment runner. GitHub Actions passed fresh `npm ci`, lint (zero errors, two existing warnings), and the standard Turbopack production build with all 33 pages for frontend commit `9e9392d`. See [Frontend QA](https://github.com/itsfarrukhali/wa-automation-client/actions/runs/52734880382). Vercel also completed its Preview deployment for that commit.
- [ ] Smoke-test the release candidate against staging: owner registration, email verification, login/refresh/logout, onboarding, owner versus staff access, and isolation across two businesses. Include browser reloads and expired sessions.
- [ ] Connect a staging WhatsApp number and verify inbound text, regular replies, approved templates, delivery/read/failed receipts and opt-out. Confirm mobile and desktop updates, duplicate receipt handling, and event recovery after a backend restart.
- [ ] Validate staging deploy configuration and operations. Confirm API origin, CORS, webhook signature enforcement, Redis, readiness and monitoring. The checked-in Render blueprint specifies Starter; the project currently uses Free by user choice. Verify cold start and scheduler behaviour on the configured hosting before relying on time-sensitive sends. Exercise Mongo backup and restore against a disposable target.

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

Both repositories now have a Node 22 QA workflow. Backend QA runs all test files in separate processes. Frontend QA runs lint and the production build. Review both workflow results for the commits selected for staging.

### Verified release candidate, 2026-12-30

Both repositories have the pushed `release/node22-qa` branch. Backend code `2c68dae` and frontend code `9e9392d` passed the clean Node 22 GitHub checks linked above. Local isolated tooling used the official SHA-256-verified Node 22.24.0 runtime. Redundant Windows clean-copy attempts were stopped after the authoritative Linux CI results: the local backend install was waiting for a MongoDB postinstall download, and the local frontend build had not completed. These incomplete attempts are not counted as passing checks.

The existing production-smoke workflow had failed before making requests because it imported `dotenv` without installing dependencies. It now runs `npm ci --omit=dev` first. The new manual staging-smoke workflow reads explicit staging URLs and a dedicated account from the GitHub `staging` environment. Its `--staging` mode fails on missing configuration, production targets, or a public-only request. Authenticated smoke now checks refresh-cookie rotation and logout cookie expiry as well as login and read endpoints. Synthetic tests exercise this lifecycle without accessing hosted databases or sending messages.

Vercel built [the frontend Preview](https://wa-automation-client-e0w509swn-farrukh-alis-projects.vercel.app), but a direct request to its API returned HTTP 302 to Vercel SSO. It has not passed application smoke tests. No separate backend staging target, deployment credential, staging account, or isolated staging storage has been confirmed. Render access is not connected in this session; a connection option was provided. No production deployment or data mutation was performed.

The user requested no browser automation. Browser acceptance remains manual; use [STAGING_MANUAL_QA.md](./STAGING_MANUAL_QA.md) for exact pages, inputs and expected outcomes. Do not mark staging acceptance complete until the deployment configuration, authenticated API checks, and the owner's browser results are recorded.

### Render connection and staging plan follow-up

Render is now connected, and the user confirmed workspace **Build with Farrukh** (`tea-cspq64t6l47c73fen6u0`). Read-only inspection found production service `srv-d92vgtlaeets73apr39g`, still on Free, branch `main`, live deploy `dep-dc37reg473hc73fd5o80`, commit `711e3e8`. Its source deploys automatically on commits. No production configuration or deployment was changed.

The new `render.staging.yaml` defines an isolated Free frontend, API and Key Value service in Virginia with separate generated secrets, a staging Redis prefix, signed webhooks, and manual deploys. The frontend uses the staging backend's public origin because Free web services cannot receive private-network requests. A Render-hosted staging frontend avoids depending on Vercel SSO access. Current official Blueprint, compute-plan, private-network, deployment, health and environment-variable references were consulted; the Render Blueprint planner accepted this configuration.

Blueprint `exs-dcqjms942hec73bv6410`, planned sync `exe-dcqjmsp42hec73bv65k0`, returned `planningOutcome=planned`. Its only actions create `zario-staging-redis-el8p`, `zario-staging-api-el8p`, `zario-staging-web-el8p`, and wire their configuration. No existing resource is adopted or updated. `autoSync=false`; service deploy triggers are off. The sync is not applied yet. Required manual values are `MONGODB_URI`, `GMAIL_USER`, `GMAIL_APP_PASSWORD`; the user confirmed a separate staging MongoDB database/user is ready and will set its URI through Render. Exact secure input steps and the dashboard sync link are in the manual QA document. Staging readiness, signed-in smoke, and browser acceptance remain pending.

Run `npm test` in the backend. The default runner uses disposable local MongoDB processes. If a Windows cache extraction is truncated, extract a clean copy from the MongoDB distribution and set `MONGOMS_SYSTEM_BINARY` to that executable. The optional `ZARIO_TEST_MONGODB_URI` fallback is for a dedicated test host. It generates a separate database per suite and drops that database on teardown. Use a test account restricted to a non-production environment.

Run `npm run lint`, `npm run typecheck`, and `npm run build` in the frontend. On Windows, `npm run build -- --webpack` is a verified local fallback when Turbopack cannot create junctions.

Run `npm run smoke:prod -- --public-only` for anonymous checks. To verify a staging candidate instead, set `SMOKE_FRONTEND_URL` and `SMOKE_BACKEND_URL` to the staging URLs. Run the authenticated checks with a dedicated staging account, then exercise WhatsApp and the booking-to-ROI flow in the browser. The current deployed build passed all 12 public checks, including CORS, the frontend API proxy, and MongoDB/Redis readiness. The first backend response took about 33 seconds. Staging acceptance for the current working tree is pending.

Before deployment, record both commit IDs, the last known-good deployment IDs, staging smoke results and a verified backup. If readiness, authentication or WhatsApp ingress regress after release, restore the last known-good builds and rerun the smoke checks. If the release changes stored data, confirm compatibility before reverting either service.
