# Quoted replies: batch 4

Implemented on the backend/frontend release branches after the owner accepted the incoming image/audio/PDF fix. No browser automation was used. This batch does not add gestures, copying, deletion or reactions (batch 5), nor any new P0 acceptance gates.

## Behavior

- Each confirmed sent/received message has an accessible **Reply** button. Pending, failed, deleted and provider-untracked messages cannot be selected. The composer shows the original message and a Cancel action; cancelling preserves the typed draft and selected attachment. Switching to Template clears the quote.
- Text and supported file attachments can be sent as replies. The client supplies only the internal original-message ID. The backend resolves its WhatsApp ID from the same business **and customer**, enforces consent/quota/connection/24-hour-window rules, persists the reply context and sends `context.message_id` to Meta. Raw client-supplied provider context is ignored. Templates are not silently sent as quoted replies.
- Quote previews appear on both incoming and outgoing replies. Original content outside the loaded page is resolved by one bounded, tenant/customer-scoped lookup. Missing/deleted/foreign originals show a neutral unavailable message. Previews are limited to 300 characters and campaign templates use their verified template identity rather than an old draft. Clicking an available quote opens its original message in the existing anchored-history view.
- Provider failures retain the quote target and composer draft. A quoted reply without a confirmed provider message ID is not marked sent. Delivery receipts use the existing tracking path.
- Public realtime events include only the necessary quote reference/can-reply metadata, triggering a thread refresh to resolve older originals without manual reload. The existing hosted callback needs only this small event-field follow-up; it already persists incoming WhatsApp context.

Provider reference: [Meta message API / MessageContext](https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-phone-number/message-api). Quote availability/rendering on WhatsApp remains subject to provider rules; adding quote context never bypasses the customer-service window.

## Verification

- `tests/message-reply.test.js`: nine integration cases cover actual text/media payloads, multipart caption+reply fields, saved context, originals beyond the current history page, foreign-business/customer/missing/bad IDs, unsent/failed/deleted/untracked originals, consent/window/quota/template guards, provider failures/unconfirmed sends, inbound quoted context, absent/foreign originals and ignoring forged raw provider context.
- Frontend `tests/reply-view.test.mjs`: five cases cover immediate confirmed-send eligibility, disabled optimistic/failure states, outgoing/incoming reference resolution, server-resolved older quotes, safe unavailable originals and bounded file/template summaries. Failed-send draft preservation and cancellation reuse the composer path; browser interaction remains owner-tested.
- Local Node 22: **29/29 backend suites, 481 tests passed**; frontend **29 unit tests passed**, typecheck and production build passed, lint had zero errors/two existing warnings; **12/12 production HTTP smoke tests passed**, including binary/multipart regressions.
- The owner sent a real quoted reply from Zario and confirmed the correct original appeared on the customer phone. Read-only DB metadata also confirmed its original-message references and `Delivered` status. This is evidence of an actual provider-accepted contextual reply, not only a mock/local quote.
- Clean Node 22 release CI passed for backend `ac10c9e` ([Backend QA](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/53301841415)) and frontend `9564f46` ([Frontend QA](https://github.com/itsfarrukhali/wa-automation-client/actions/runs/53301853885)). These source commits include the complete quoted-reply implementation; subsequent docs-only updates do not change runtime behavior.
- Hosted callback follow-up `fb8e2bb` passed its full deployed-version suite ([CI](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/53301603655)) and was fast-forwarded onto main. Render deployment `dep-dcsffae1egvs73cgnfn0` became **live at 2027-01-02 13:12:48 UTC**, followed by HTTP 200/healthy. Only the small media/context hotfix is deployed there; no full release, plan change, secret change or database migration was performed.
- Incoming quoted-message rendering is covered automatically; a fresh customer-to-Zario quoted reply remains available as the owner's manual check unless confirmed separately. The owner's explicit response confirmed outgoing quote rendering on the customer phone.

## Short manual script

1. In a consented customer's open reply window select Reply under a received text/image/audio/document, type a short response and send. Confirm the original quote on WhatsApp and delivery/read transitions.
2. Select Reply under a sent message and send a small supported attachment. Confirm its quote and file/caption at the customer phone.
3. Select Reply, type a draft, cancel the quote; the draft must remain. Select another original and simulate a failed send; draft and quote must remain. Cancel before switching to an approved template when the window is closed.
4. From the customer phone quote an earlier Zario message and reply. In Zario confirm the quoted original, including an older original outside the loaded page; click it and return to latest history. A missing original must say unavailable without exposing another customer's content.
