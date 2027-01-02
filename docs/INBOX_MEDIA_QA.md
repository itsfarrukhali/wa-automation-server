# Inbox media: batch 3

Implemented in the backend/frontend release branches. Automated verification uses synthetic files, a disposable MongoDB and a deterministic Meta transport. No browser, customer message, paid storage, production database change or deployment is part of this batch. Real Meta delivery and owner UI acceptance remain in the existing batch 6; mocked responses are not evidence of live delivery.

## Behavior

- Inbound image, document and audio webhooks persist the media ID, MIME, sanitized filename, hash and voice marker without downloading files in the webhook handler. Captions and duplicate-message handling are preserved. Existing messages without a media ID ask the customer to resend.
- Each image/document/audio card loads on request through `GET /api/v1/messages/:messageId/media`. Images can be enlarged; voice/audio has native playback controls without autoplay; PDFs use the browser's native viewer with a private validated Blob URL and new-tab/download fallbacks; UTF-8 text has a bounded escaped preview; Office documents have metadata and download. Do not add iframe `sandbox` to the native PDF preview: it blocks Chrome's PDF renderer. Unsupported playback formats offer download. Video, recording and transcription are outside this batch.
- The paperclip composer sends one image, document or audio file, with an optional image/document caption. The original draft and selected file remain on failure. Audio captions are rejected explicitly. No automatic retry follows a provider/network failure; check the thread before retrying an uncertain send.
- `POST /api/v1/messages/media` validates the file and normal customer/window/plan/connection guards, uploads binary multipart to Meta, then sends the returned media ID. Only a confirmed message ID marks the message sent. Existing receipt webhooks and realtime events update its delivery status.

## Intentional limits on Free hosting

| Operation | Limit / formats |
| --- | --- |
| Upload | One file, 8 MiB total file bytes; images limited to 5 MiB |
| Download/preview | 16 MiB file bytes; images limited to 5 MiB |
| Images | JPEG, PNG, static WebP |
| Documents | PDF, UTF-8 TXT, DOCX, XLSX, PPTX; legacy DOC/XLS/PPT, archives, HTML/SVG and executable uploads are rejected |
| Audio | MP3, M4A, AAC, AMR, Ogg/Opus; browser codec support varies, with download fallback |
| Captions | At most 1,024 characters, image/document only |

These are Zario resource limits, not a promise of all provider limits. Next's default 10 MiB proxy buffer accommodates the 8 MiB file plus multipart overhead. No experimental buffer increase is needed. File signatures/MIME/extension validation is not an antivirus scan.

## Private access and availability

Verified same-business staff/owners only; foreign/deleted customer files return 404 before contacting Meta. Private media IDs/hash/URLs are omitted from message JSON and realtime payloads. Tokens stay on the backend. Provider lookup binds the media ID to the business phone number; downloaded bytes must match the provider SHA-256. Only allowlisted HTTPS media hosts are fetched, redirects are not followed, requests time out and streamed bytes are capped. Documents are served as attachments; downloads use `private, no-store` and an isolated content policy. Active request slots are bounded and survive a browser disconnect until an in-flight provider operation finishes.

No file is published or written to ephemeral hosting disk. Blob URLs stay out of persistent/query storage and are revoked/requests aborted on message unmount, account/session change and cleanup. Provider media is **not a permanent archive**. A fresh URL is obtained on each request, with one refresh if the download URL expired; unavailable media shows a resend error. [Meta media documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media) describes provider URL and media-ID lifetimes.

## Automated verification

- Backend `tests/media.test.js`: multipart binary upload and actual send payload, image/document/Opus routes, read receipt transition, inbound metadata/caption/idempotency, tenant/staff/deleted-customer access, consent/window/quota guards, malformed/multiple/oversized/disguised files, provider failures, no false sent result, safe filenames, stale URL refresh, hash/MIME mismatch, unsafe URLs/redirects, bounded streamed responses and concurrency/disconnect handling.
- Frontend `tests/media.test.mjs`: private URL cleanup, late-response logout protection, deduplicated downloads, retry, unsafe/empty/oversized blobs, bounded text preview, native multipart boundaries, no mutation retry on 502, exact binary bytes and session recovery.
- Production HTTP smoke tests use a local synthetic provider to verify bearer forwarding/private cache headers, unauthorized denial, exact binary bytes and a full 8 MiB multipart upload through Next. CI builds with the local provider origin solely for these tests; no live provider requests are made.
- Full Node 22 backend regression suite and frontend types, lint, production build and HTTP smoke checks are required before handoff. See the completion evidence below.

## Owner manual acceptance, when a test WhatsApp number is connected

1. Open Inbox and a consented test customer chat. From the customer phone send a JPEG/PNG with a caption, a PDF, a TXT document and a normal WhatsApp voice note. Each should appear without refresh and preserve its caption/name.
2. Click Preview image, enlarge/close it; load/play/pause/seek the voice note; open the PDF/text preview and download the file. If a browser blocks PDF/codec playback, confirm the displayed Download fallback works.
3. Within the customer's 24-hour reply window click the paperclip, choose a small image/PDF and optional caption, then Send. Confirm the customer receives the actual attachment/caption and Sent → Delivered → Read updates. Send a supported audio file without a caption as well.
4. Try an EXE renamed PNG, SVG, >5 MiB image, >8 MiB document and audio with a caption. Expect a clear rejection and no false sent message. Retry with a valid file. Remove/reselect the same file to check cancellation.
5. Switch conversations/accounts after loading media. A different business must not see/load the earlier message/media. A closed customer-service window and opted-out customer must not permit attachments.
6. An old/unavailable provider file must show a resend error rather than a broken image or a public URL. Do not use customer-sensitive files for QA.

## Completion evidence

Local Node 22.24.0: **27/27 backend suites, 467 tests passed**, including 13 media integration/security cases. Frontend **22 unit/session/inbox tests passed**, typecheck passed, lint had **0 errors and the two existing unrelated warnings**, isolated production build passed, and **12/12 HTTP smoke tests passed** (including full-size multipart/binary proxy checks). The user's running development build was not replaced.

Clean Node 22 GitHub CI also passed for the exact implementation commits: backend `523bd67` ([Backend QA run](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/53296620929)), frontend `51604fe` ([Frontend QA run](https://github.com/itsfarrukhali/wa-automation-client/actions/runs/53296637582)). Both changes are on `release/node22-qa`; this task did not deploy staging or production. Live Meta and manual playback remain deferred, as above.
