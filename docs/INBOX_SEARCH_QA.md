# Inbox search and pins acceptance

Implemented scope: inbox name/phone/contact/history/filename search, conversation text/date search, authenticated old-message selection, newest activity ordering and up to three personal pins per user/business. This does not change the frozen operational P0 checklist or implement the later media-send/reply/reaction batches.

## Automated verification

- Node 22 full backend run: 454 passing tests, 26/26 suites passed on Windows; the existing POSIX-only graceful-signal test is skipped on Windows rather than misreported as passed.
- Eleven new disposable-Mongo regressions cover historical matching without corrupting latest preview/unread state; name/formatted/local phone and contacts without messages; search scopes/literal punctuation; foreign/deleted records; sorting and pagination; five concurrent pin attempts with only three admitted; idempotency/unpin; independent staff pins and route authorization; inclusive business-calendar dates and DST; invalid inputs; and 61 equal-timestamp messages paginated without loss.
- Frontend Node 22 typecheck and four new ordering/deduplication/calendar tests passed. Lint has zero errors and the same two existing warnings. Isolated Webpack production build passed, followed by all ten production HTTP smoke checks. The localhost development build directory was not overwritten.
- Clean hosted Node 22 CI passed for backend source `4249019`: [run 53293479592](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/53293479592), including the full suite and disposable backup/recovery drill. Frontend source `69f4864` passed fresh install, lint, session/inbox tests, standard production build and HTTP smoke: [run 53293486733](https://github.com/itsfarrukhali/wa-automation-client/actions/runs/53293486733). These are code-commit results; subsequent QA-document-only updates do not change runtime behavior.
- Automated tests use disposable local MongoDB/provider fixtures. No live customer message or staged customer-data mutation is needed for this scope. Browser automation was not used.

## Owner's manual check on localhost

1. Open Inbox. Search an existing customer's name, formatted `+92 ...` number and local `03...` number. Select Contacts to find an existing customer with no previous messages, then open that customer.
2. Select Message history and search a phrase from an older message. The row's main preview must remain the true latest message; a separate Match preview should appear. Open the row to see the highlighted matching message. Use Back to latest to restore the regular thread.
3. Select Files & media and search an already stored attachment filename or media type. This searches stored metadata, not document contents or voice transcription. Upload/receive/playback implementation is a later requested batch.
4. Open the chat-header search icon. Search text or a filename, then choose From/To dates. Dates and displayed message times use the business timezone shown in the panel. Equal From/To means that entire calendar day, including its last millisecond. Clear with Back to latest. Load earlier results when more than 50 match.
5. Pin three chats using the visible pin buttons. Reload: all three must remain pinned at the top. Attempt a fourth: the server must reject it with an unpin-first explanation. Unpin one and pin another. Each staff member has their own three pins; another member's pins must not change.
6. Receive/send an authorized normal test message if a provider is available. An unpinned active conversation should move above older unpinned rows, while pins stay at the top. While a chat search is active, an unrelated new message must not be inserted into the filtered results.

## API and rollout notes

- Inbox accepts `searchScope=all|contacts|messages|files`, `search`, `page` and `limit`, combined with existing unread/status/assignment/audience filters. The response includes true latest preview, separate `searchMatch`, `isPinned`, personal `pinnedCustomerIds` and pagination metadata.
- `PATCH /api/v1/messages/conversations/:customerId/pin` accepts JSON `{ "pinned": true|false }`. It uses authenticated identity and validates customer ownership. No client-supplied user/business identity is accepted.
- Conversation reads accept `search`, `dateFrom`/`dateTo` as `YYYY-MM-DD`, or a separate `anchorId`. Composite `before` + `beforeId` pagination prevents equal-timestamp skips. Dates are evaluated in the configured business timezone, with UTC fallback only if the stored timezone is invalid.
- New `InboxPreference` collection has a unique business/user index and bounded personal pins. No existing messages or conversations are rewritten. Deploy frontend/backend together: the new frontend consumes the new search/cursor/pin response fields.
- Searches are bounded, literal and server-side; all lookups retain business/customer scope. Regular thread caches and filtered-search caches are separate; realtime events invalidate filtered results rather than injecting unfiltered messages.
- Production deployment is not part of this implementation request. UI/gesture verification remains the owner's manual step because browser use was prohibited.
