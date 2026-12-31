# Staging manual acceptance

For the current login/session release, use the focused [session acceptance checklist](./STAGING_AUTH_SESSION_QA.md). It records automated evidence separately from the seven pending user-run browser checks.

Use the confirmed staging frontend URL, not the production app. Browser checks are performed by the project owner. Record the release commit, browser, time, result and a screenshot/error for each failure. An automatic Vercel preview is not proof of an isolated staging backend: its API origin must be checked first.

## Current Render setup step

The isolated staging Blueprint is applied in the confirmed **Build with Farrukh** workspace. [Blueprint sync reference](https://dashboard.render.com/blueprint/exs-dcqjms942hec73bv6410/sync/exe-dcqjmsp42hec73bv65k0). It created only new Free resources: `zario-staging-api-el8p`, `zario-staging-web-el8p`, and `zario-staging-redis-el8p`. Production services are outside this Blueprint. The required database and Gmail environment values have already been configured through Render; they must not be pasted into chat or committed.

The resources are now live. Frontend: https://zario-staging-web-el8p.onrender.com. Backend: https://zario-staging-api-el8p.onrender.com. `MONGODB_DB_NAME=zario_staging` explicitly selects the restricted staging database when the secret URI omits its database path. Startup inserts missing category/city reference rows without overwriting existing settings. Both services remain Free with manual deploys; scheduled notification processing is disabled until test recipients are configured.

Signed-in application smoke passed: **26 passed, zero failed, two WhatsApp checks explicitly skipped**. The user manually verified only the QA account in `zario_staging.users`, because Gmail SMTP times out on Render Free. Email delivery remains pending; no email-verification bypass was added to application code. The corrected app login credentials remain in the ignored local `backend/.env.staging` file. Re-run with `node --env-file=.env.staging scripts/smoke-production.js --staging --app-only` on Node 22.

The missing verification landing route is fixed. Query-token email links now show **Confirm email**, and legacy path-token links are retained. These pages are outside the guest-only layout. Actual email delivery/token activation still needs acceptance after transport setup. Both QA workspaces have now completed core onboarding with WhatsApp deferred; their dashboards are accessible without a connection. Owner A manually confirmed the new setup-later CTA and dashboard notice.

The two-business live run passed **57 onboarding/data-isolation checks**. Each owner's final application smoke also passed **26 checks**, with two WhatsApp checks explicitly skipped. It covered customers/services/bookings, private inbox notes/context, campaign reports/outcomes, costs, payments/refunds and invalid mixed-tenant references. QA campaigns were cancelled, bookings archived, customers soft-deleted and services deactivated. Cancelled QA campaign history and notes against deleted QA customers can remain as audit records. No messages were sent.

Twelve live owner/staff role/lifecycle checks also passed. A temporary synthetic staff user was created within the existing Free subscription quota, tested and deactivated. Its previous bearer token was rejected afterwards. An inactive **QA temporary role check** user can remain in the staff history because removal uses the app's soft-delete behaviour. Missing nested plan defaults found during this check were fixed without a plan upgrade or changes to explicit limits/billing status.

## Setup

- Render backend: deploy `release/node22-qa` after Backend QA succeeds; use Node 22, `npm ci`, `npm start`, and `/api/ready` as the health check. Keep the approved Free plan.
- Use a separate staging MongoDB database/account and Redis key prefix. Configure staging frontend origin in `CLIENT_URL`/CORS, production cookie settings, signing/encryption secrets, and signature-required WhatsApp webhooks. Do not attach production storage to a staging service.
- Render frontend: the Blueprint wires `BACKEND_API_ORIGIN` to the staging backend and uses the same-origin `/api/v1` proxy. If Vercel previews are used later, configure their backend origin and access protection separately; the original preview required SSO.
- The backend GitHub `staging` environment needs variables `STAGING_FRONTEND_URL`, `STAGING_BACKEND_URL`, and secrets `STAGING_SMOKE_EMAIL`, `STAGING_SMOKE_PASSWORD` for a dedicated verified test account. Separate secret names prevent fallback to the existing production smoke credentials. Once the workflow exists on the default branch, dispatch **Staging smoke tests** against the release branch. Alternatively run locally with `SMOKE_FRONTEND_URL`, `SMOKE_BACKEND_URL`, `SMOKE_EMAIL`, `SMOKE_PASSWORD` and `node scripts/smoke-production.js --staging`.
- Use only your authorized testing WhatsApp number. Connecting a number already used in production can change webhook routing; confirm the intended number and connection before doing so.

## Browser checks

The first four onboarding steps set up the workspace. At step 5, choose **Set up WhatsApp later — open dashboard**; no phone ID, WABA ID or token is required for that option. The dashboard should show **Your workspace is ready. WhatsApp can wait.** Customers/bookings remain usable, while messaging and campaign launch stay unavailable until a real verified connection exists. Settings exposes advanced manual setup only when requested. Do not mark onboarding complete by editing the database.

For additional manual isolation checks, use separate Chrome profiles or a normal/incognito pair so the two accounts do not share cookies. Create a clearly named QA customer under business A; it must not appear under B. Repeat B→A. Do not connect the shared production/testing WhatsApp number merely to complete this check. Live messaging/webhook tests remain separate and require confirmed provider routing.

1. **Login and session:** Open `/login`. Enter the staging test account's **Email** and **Password**, then log in. Reload the dashboard; it should remain signed in. Log out, then open `/dashboard/messages` directly; it should return to login. Repeat with a staff account. Staff must not gain access to owner-only campaigns or settings.

2. **Inbox live updates:** Open `/dashboard/messages` and select your testing customer. From the customer phone send `QA-STAGING-IN-01`. It should appear once without refreshing. Reply from the inbox with `QA-STAGING-OUT-01`. Keep the customer chat closed until **Delivered** appears, then open it and verify **Read** appears without refresh. Note send and appearance times. A Free Render cold start can delay initial processing; separate that from delays after the service is warm.

3. **Customer panel and assignment:** Toggle **Customer details** in the chat header. Check name, phone, email, consent, last visit and bookings against `/dashboard/customers`. Close the panel and ensure the chat expands. Assign the chat to a test staff member, change status to **Pending**, reload, and verify both values persist. Restore **Open** and the intended assignment.

4. **Saved replies and automation:** Insert a saved reply, change its text to `QA saved reply edited`, and send it to the test number. Only the edited text should arrive. In `/dashboard/automations`, create an isolated keyword rule for `qa-staging-rule-01` with reply `QA automation confirmed`. Send that keyword from the phone and verify one matching reply. Disable the QA rule afterwards.

5. **Labels and targeting:** In `/dashboard/audience`, create label `QA staging` and apply it only to the testing customer. Create a segment filtered by this label. In `/dashboard/campaigns`, choose **New campaign**, name `QA staging release`, and target that label/segment. Preview recipients: only the intended testing number should be eligible. Stop if any real customer is included.

6. **Campaign delivery and attribution:** For the authorized test recipient, choose custom text `QA staging campaign message` only when the customer-service window is open; otherwise select an approved template and verify its actual preview. Launch once. Confirm the received content matches the chosen send mode and delivery/read counts update. Reply `QA campaign reply` from the phone; the campaign report should show the responding customer and link to the correct chat. No duplicate send should occur after reload.

7. **Booking and ROI (staging records only):** After the campaign send, create a new booking for the same testing customer. For reproducible figures use a staging service priced at **1,000**, record a payment of **1,000**, and record campaign cost **100** in the business currency. Expect one converted customer, booking value **1,000**, received revenue **1,000**, and ROI **900%**. For a synthetic issued refund, open the booking's **Record issued refund** form: **Refund amount = 200**, **Refund method = cash**, **Reason = QA staging issued refund**. Expected received revenue becomes **800**, net after campaign cost **700**, ROI **700%**. These forms record ledger entries; they do not transfer money. Reopening or reloading must not create a second payment/refund.

8. **Exclusions and isolation:** Cancel the disposable booking and check that it no longer contributes to active/completed booking revenue. Sign in to a second staging business and ensure the first business's customer, messages, campaign and bookings are absent. Repeat the key inbox/panel actions in a narrow/mobile viewport and check for clipped controls.

## Result to send back

For each item send `PASS`, `FAIL`, or `BLOCKED`. For failures include the page, action, expected result, actual result and time. Include whether the inbox updated without refresh and whether Render was cold. Keep staging release acceptance pending until the API smoke and these manual checks have both completed.
