# Staging manual acceptance

Use the confirmed staging frontend URL, not the production app. Browser checks are performed by the project owner. Record the release commit, browser, time, result and a screenshot/error for each failure. An automatic Vercel preview is not proof of an isolated staging backend: its API origin must be checked first.

## Current Render setup step

The isolated staging Blueprint has been planned and validated in the confirmed **Build with Farrukh** workspace. Open [the staging sync](https://dashboard.render.com/blueprint/exs-dcqjms942hec73bv6410/sync/exe-dcqjmsp42hec73bv65k0). It proposes only new Free resources: `zario-staging-api-el8p`, `zario-staging-web-el8p`, and `zario-staging-redis-el8p`. Production services are outside this Blueprint.

Supply `MONGODB_URI` for the restricted staging database user, `GMAIL_USER` for the staging email sender, and `GMAIL_APP_PASSWORD` for that sender in the Render Dashboard. Do not paste credentials into chat. If the sync screen does not provide secret inputs, approve/apply the planned sync, then open **zario-staging-api-el8p → Environment → Edit**, add the three keys, and **Save, rebuild, and deploy**. Initial backend deployment can fail until these required values exist. Confirm the MongoDB connection string explicitly selects the staging database.

Tell the agent when the values are saved. The agent will monitor actual service/deploy IDs and URLs, check readiness/CORS/proxy, and finish the remaining staging account and signed-in smoke setup. Blueprint sync is manual and both service auto-deploy triggers are off. The checked-in source is `render.staging.yaml`; frontend and backend repositories both use `release/node22-qa` on Node 22.24.0. Scheduled notification processing is disabled initially to avoid running it before test recipients are configured.

## Setup

- Render backend: deploy `release/node22-qa` after Backend QA succeeds; use Node 22, `npm ci`, `npm start`, and `/api/ready` as the health check. Keep the approved Free plan.
- Use a separate staging MongoDB database/account and Redis key prefix. Configure staging frontend origin in `CLIENT_URL`/CORS, production cookie settings, signing/encryption secrets, and signature-required WhatsApp webhooks. Do not attach production storage to a staging service.
- Vercel frontend: deploy the same branch and set `BACKEND_API_ORIGIN` to the staging backend. Prefer `NEXT_PUBLIC_API_BASE_URL=/api/v1` for the same-origin proxy. Verify the preview deployment's access protection permits the intended test users and smoke runner.
- The backend GitHub `staging` environment needs variables `STAGING_FRONTEND_URL`, `STAGING_BACKEND_URL`, and secrets `STAGING_SMOKE_EMAIL`, `STAGING_SMOKE_PASSWORD` for a dedicated verified test account. Separate secret names prevent fallback to the existing production smoke credentials. Once the workflow exists on the default branch, dispatch **Staging smoke tests** against the release branch. Alternatively run locally with `SMOKE_FRONTEND_URL`, `SMOKE_BACKEND_URL`, `SMOKE_EMAIL`, `SMOKE_PASSWORD` and `node scripts/smoke-production.js --staging`.
- Use only your authorized testing WhatsApp number. Connecting a number already used in production can change webhook routing; confirm the intended number and connection before doing so.

## Browser checks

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
