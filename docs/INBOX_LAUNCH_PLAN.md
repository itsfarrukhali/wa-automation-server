# Zario requested inbox launch scope

Status: batches 1–2 (search/pins) are implemented with automated checks; see [INBOX_SEARCH_QA.md](./INBOX_SEARCH_QA.md). Batch 3 media is implemented and owner-accepted after the hosted callback/PDF fixes ([incident evidence](./INCOMING_MEDIA_INCIDENT.md)). Batch 4 quoted replies are implemented with automated checks and owner-confirmed outgoing WhatsApp quoting ([INBOX_REPLY_QA.md](./INBOX_REPLY_QA.md)). Batches 5–6 remain planned; final staging/provider acceptance is not replaced by the local pilot tests. This is the owner's new explicit request after frozen operational acceptance; previously accepted P0 tasks stay accepted. Formal email and WhatsApp release acceptances remain deferred until their existing checklist is satisfied. No paid resource, browser interaction, deployment, account setup or customer message is authorized merely by this document.

## Deadline and delivery order

The owner's deadline is the next day. Deliver in the six batches below, test each batch and run final clean Node 22 checks before a staging deployment. Do not add voice recording, transcription, a new storage platform, AI search or unrelated UI polishing. Receiving and playing an existing customer voice note is included. Provider access and email/domain verification are external dependencies, so live acceptance cannot be promised before access works.

| Batch | Requested behavior | Acceptance |
| --- | --- | --- |
| 1 | Inbox search by customer name/number, message content and attachment filename/type; chat message search/date filtering; newest active conversations first | Search older messages without changing the true latest-message preview; search beyond loaded pages; same-business results only; select/jump to the matching message/date |
| 2 | Maximum three pinned chats | Persist pins per signed-in user and business; reject a fourth pin on the server, including concurrent requests; pinned rows first, then latest activity; new inbound/outbound events reorder without refresh |
| 3 | Incoming image, document and audio/voice-note display; outgoing file attachments | Signed inbound media metadata saved; authenticated image preview, file download and audio controls; file upload to Meta then actual send; size/type validation; no customer file made public |
| 4 | Reply to a specific message | Quote preview/cancel in composer; tenant-checked provider message context; quoted inbound replies displayed; missing original handled without leaking another conversation |
| 5 | Desktop right-click/mobile long-press menu, Copy, Copy Message Link, Delete and reactions | Accessible menu button as well as gestures; copy text/link; authenticated internal message deep link; personal Zario hide with confirmation; Meta-backed reaction add/change/remove and incoming reaction updates |
| 6 | Live provider acceptance and release checks | Email activation/reset link in a real inbox; Meta test-recipient send/receive/receipts/image/file/voice/reply/reaction/opt-out; offline/failure/retry handling; clean Node 22 checks and owner manual UI acceptance |

## Baseline findings before batches 1–3

- `message.service.js` inbox search uses `$text` on message content before grouping. It does not search customer name/phone and can replace the latest-message preview with an older matching message. Match search results separately from the latest-message/unread aggregation.
- Inbox rows already sort by last message time; five-second fallback polling and realtime event handling already exist. Verify/reuse this flow rather than adding a new realtime system.
- `MessageLog` has media/context/reaction schema scaffolding, but media identifiers and the complete provider/download/upload/UI operations are missing. `mediaHandler.utils.js` is empty. Do not mistake schema presence for working attachments or reactions.
- Conversation assignment/status is already persisted. Keep those permissions/filters working when adding pins/search.
- The frontend thread currently renders text/template messages and a text/template composer. The React Query thread currently keys only by customer; include search/date/anchor options in query keys and avoid injecting unrelated realtime messages into filtered results.
- Email currently uses Gmail SMTP. Add a configurable Resend HTTPS transport while retaining the existing template generation and token checks; changing a sender setting alone will not bypass hosted SMTP restrictions.

## Testing options for the two deferred P0 items

### Email

1. For immediate real inbox testing without a custom domain, use Resend's testing sender `onboarding@resend.dev` and the exact email associated with the Resend account. Test signup verification and password reset using that authorized QA recipient. Do not redirect all customer verification messages into an owner's mailbox or add a verification bypass.
2. Resend's `delivered@resend.dev` and other special recipient addresses simulate delivery events; they cannot substitute for opening a real received verification/reset link.
3. To send real customer email, verify a domain/subdomain whose DNS the owner controls. An `onrender.com`/`vercel.app` app URL alone does not give the owner the DNS control needed to verify the parent domain. An already owned domain can be used independently of the website's hosting.
4. One verified Zario sender domain can serve all businesses' platform verification/reset emails. Recipient domains do not consume verified sender-domain slots; per-business branded senders are outside this launch scope.
5. Current Resend pricing lists three custom domains and a 100/day Free sending limit. Keep paid overages/upgrades disabled. Actual email delivery acceptance stays pending until the selected transport/recipient works.

Sources: [Resend testing-sender restriction](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain), [test recipient events](https://resend.com/docs/dashboard/emails/send-test-emails), [current pricing](https://resend.com/pricing).

### WhatsApp

Use the existing Meta developer app's test setup if it is available: test business phone identity, temporary token, authorized personal recipient and the staging webhook. Generate/enter tokens through secure local/Render fields, never chat. The developer test route does not require building Zario Embedded Signup first. Account-specific Meta restrictions still apply; do not promise to bypass them.

Start with a test template, reply from the authorized personal recipient to open the service conversation, then exercise normal chat and attachment/reaction payloads that the test account supports. Record real send/receive/status evidence. A simulated provider/local signed webhook fixture is useful for repeatable application tests, but does not close actual Meta acceptance. An unofficial QR-session/WhatsApp Web integration is not part of this implementation plan.

Sources: [Meta Cloud API setup](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started), [official Meta API collection](https://www.postman.com/meta/whatsapp-business-platform/collection/wlk6lh4/whatsapp-cloud-api).

## Implementation boundaries

- Search is server-side, escaped/bounded and paginated, with business/customer ownership enforced before reading messages. Date boundaries use the business timezone with inclusive dates; return deterministic cursors/anchors for old messages. Search attachment names/types, not OCR or the contents of arbitrary uploaded documents. Voice-content transcription is not included.
- Pins are personal per signed-in user and business, with an atomic server-side three-item cap. Pins never become authorization grants. Deleted/foreign customers cannot be pinned.
- Incoming media stores the provider media ID, MIME, safe filename and optional caption; never persist a temporary download URL as a permanent public link. Retrieve/refresh provider URLs on the backend, validate provider hosts/redirects and enforce tenant access. Never send the WhatsApp access token to the browser.
- Uploads go through bounded multipart handling and provider upload/send; inspect bytes as well as MIME/extension, reject executable/active content, and sanitize filenames. Preserve binary data through the Next API proxy. Do not put media on Render's ephemeral filesystem as durable storage or reuse the backup bucket/encryption key for public attachments.
- Show image preview, document metadata/download and native audio playback without autoplay. Support expired/unavailable media explicitly. Provider media availability is not a permanent archive guarantee.
- Reply uses the original provider `context.message_id`, checked against the same business/customer. Incoming quoted context and reactions are reconciled idempotently; reactions must not trigger an ordinary new-message automation or falsely open a text reply window.
- Reactions are sent to Meta and reflected after provider acceptance; distinguish pending/failure and process incoming reaction updates. Do not display a local emoji as if it reached the customer. Apply provider age/type limits.
- Copy Message Link is a Zario URL requiring login and tenant access, not a publicly accessible WhatsApp message URL. Resolve/highlight older message anchors.
- Delete is initially **Remove from my Zario view**, with clear confirmation and a soft hide. It does not recall the customer's WhatsApp copy, physically erase the message or change campaign/booking financial analytics. No undocumented Cloud API "delete for everyone" promise. Wider shared deletion needs an explicit later product decision and is outside this plan.
- All free-text actions/attachments continue to honor verified connection, consent/opt-out, quotas and the customer-service window. A closed window uses approved templates, not a client-side bypass.

Reference: [Meta message API: context, reactions and media](https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-phone-number/message-api).

## Verification and completion rule

Backend regressions must cover tenant boundaries, escaped phone/name/history search, real latest preview/unread counts, bounded concurrent pins, media validation/private access, same-conversation reply/reaction targets, duplicate webhooks and unchanged analytics after a personal hide. Frontend checks cover types/build, filtered realtime caches, old-message navigation, upload progress/error preservation, gesture/menu accessibility and object-URL cleanup.

No browser automation unless the owner requests it; provide a short manual script for the owner. Use disposable local DB/provider fixtures for automated tests and authorized QA recipients for live tests. Keep credentials/customer files out of Git and public logs. Stage only after the intended source passes clean Node 22 checks. Production deployment is a separate reviewed action after accepted UI/provider results. Do not mark a whole batch complete solely because its UI or model fields exist.
