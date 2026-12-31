# Staging login and session acceptance

Target: https://zario-staging-web-el8p.onrender.com

Frontend session release `ece408f` is live on staging as Render deploy `dep-dcqm3sui0phs73c334gg` (2026-12-30). Its original backend acceptance used `1dd8306`. Subsequent operational fixes were introduced in `97e7c4d` and are deployed from source `6777869`; see RELEASE_AUDIT for the current deployment reference. Production is unchanged.

## Automated evidence (2026-12-30)

- Backend auth suite: 60 passing, including six additional lifecycle regressions for actual access/refresh JWT expiry, stored-session expiry, password change/reset revocation and session-list cleanup. Tests use disposable local MongoDB and stubbed email; staging passwords are unchanged.
- Clean Node 22 backend CI for `377d803`: 411 tests across 22 isolated suites plus the disposable backup/restore drill. [Run](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/52827800574).
- Frontend session regressions: 12 passing. Coverage includes concurrent requests sharing one renewal, logout/account-switch races, identity consistency, temporary network errors, bounded retries and avoiding duplicate mutation retries after network/server errors.
- Clean Node 22 frontend CI for `ece408f`: fresh dependency install, lint (zero errors/two existing warnings), production build (34 pages), 12 session regressions and 10 HTTP route tests passed. [Run](https://github.com/itsfarrukhali/wa-automation-client/actions/runs/52827989912).
- Live staging session smoke: 24 passing, zero session-cleanup failures. Both owners were checked through the same-origin frontend API: cookie flags/path, matching identity at backend/proxy, cookie rotation, independent device sessions, safe session listing, single-device logout and missing-cookie rejection. Six anonymous deep-route reloads also redirected correctly. No passwords, customer records or provider settings were changed. No messages/emails were sent.
- After deploy `dep-dcqm3sui0phs73c334gg` became live, all 24 session checks passed again. The signed-in application smoke then passed 26 checks with zero failures and two explicitly skipped WhatsApp checks. Test-created sessions were logged out.
- `npm run smoke:staging:sessions` repeats the live checks using the ignored `.env.staging`; it is restricted to the confirmed staging URLs. CI only syntax-checks this cloud helper; it does not run it automatically.

HTTP route checks do not execute browser JavaScript. The project owner has now confirmed all seven manual checks below passed, including client hydration, visual privacy after logout, tab synchronization and long-running renewal. The agent did not use a browser. A session hint is a routing convenience, never authorization.

## Fixes included

1. Renew access before expiry while a workspace stays open; refresh on focus and retry an explicit authentication rejection once.
2. Share one renewal across concurrent requests and serialize rotating-cookie operations across tabs using Web Locks where available.
3. Reject late renewal results after logout/account changes and prevent a request from acquiring a different account's credentials.
4. Cancel/clear React Query state when signing out or signing into another account; hide protected children as soon as session state clears.
5. Synchronize login/logout across tabs using a non-secret storage event. Access and refresh tokens are never put in browser storage.
6. Keep logout failures visible so a network failure is not reported as a successful server logout.
7. Protect anonymous platform-admin route reloads as well as dashboard/onboarding routes.

Server logout removes the selected refresh session. Already-issued access JWTs retain their existing short lifetime; logout-all and password changes/resets invalidate access tokens through the existing token-version mechanism. This release does not claim immediate per-device access-token revocation.

## User-run browser checks (passed)

Result: the project owner reported all seven checks passed against the staging session release. The steps below are retained for future regression testing.

Use staging only. Keep credentials, cookies and tokens out of screenshots/chat.

1. **Login validation:** Open `/login`. Try your QA email with a wrong password once; a readable error should appear. Then use the correct QA password; your dashboard should open. Avoid repeating wrong attempts because account lockout is intentional.
2. **Signed-in reloads:** Open `/dashboard`, `/dashboard/inbox`, `/dashboard/customers`, `/dashboard/bookings` and `/dashboard/campaigns`. Press Ctrl+Shift+R on each. Your account should restore, with no redirect loop, stuck spinner or other business's data.
3. **Two tabs and logout:** Open the same staging account in two normal tabs. Sign out from one. Both should leave protected content. Press Back and reload in the second tab: old customer/booking content should stay hidden and sign-in should be required.
4. **Account switch:** In that same browser, sign into QA owner B. Confirm its business name and customer/booking lists. Open a second tab, sign out and sign into A in the first tab. The second tab should synchronize to the new session without retaining B's data. Use separate browser profiles if you want both owners signed in independently; normal tabs share one cookie jar.
5. **Open-page expiry:** Sign in and leave the dashboard open for at least 16 minutes (the current access-token lifetime is 15 minutes). Then open Customers, Bookings and Inbox without refreshing. The app should keep working through renewal. If DevTools Network is open, `/auth/refresh` should succeed; do not copy its headers/body into chat.
6. **Missing/expired session:** While signed in, DevTools → Application → Cookies → staging frontend domain: delete only `refreshToken`. Reload `/dashboard/inbox`. You should reach a usable login form with no loop or old data. Sign in again. The API expiry cases are also covered automatically; this manual check verifies the browser UI.
7. **Offline logout:** While signed in, DevTools → Network → Offline, then click Logout. A readable sign-out failure should appear. Restore Online and click Logout again; sign-out should complete and reload should require login.

For future reruns, report each number as PASS/FAIL and the failing route/error if any. Do not send passwords or cookie values. Current acceptance is based on the project owner's explicit confirmation, separately from automated evidence.

Real verification-email delivery and browser reset-password links remain deferred by the user's earlier decision. The local API token-confirmation/reset logic is tested with stubbed email, which does not prove hosted mail delivery.

Session lifecycle and cookie handling were reviewed against the [OWASP session-management guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
