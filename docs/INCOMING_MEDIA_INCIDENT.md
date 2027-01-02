# Incoming media placeholders: deployment mismatch

The local sender and UI used the media-capable release branch, but Meta's hosted callback still ran main commit `711e3e8` (deployed 2026-11-25). A read-only metadata inspection confirmed recent inbound image/audio/document records had `contentType: media` but no media object/reference. Outbound media had a provider reference and could load normally. This was not a missing play button alone: the original incoming media IDs had already been discarded.

## Targeted remedy

- Prepare `fix/incoming-media-webhook` from the exact live commit: persist bounded/sanitized media metadata in the webhook, add the corresponding schema fields and public realtime metadata, and keep provider IDs/hashes/URLs out of public JSON/events. No dependency, environment, pricing, database migration, scheduler or unrelated release changes.
- A correctly authenticated provider replay can repair a record missing its media reference; it must not repeat messages, interactions or automation side effects, or attach media to a foreign business.
- Keep the same replay repair in the main release branch for the later release.
- The frontend now recognizes legacy media placeholders and renders an unavailable-attachment card with a resend explanation. It cannot reconstruct discarded provider IDs. New image, voice and document messages must be resent after the hosted callback is updated.

## Verification

Five new tests exercise the signed HTTP webhook for images/voice/documents, unsigned denial, legacy replay/idempotency, foreign-business rejection, MIME/filename normalization and public metadata privacy. All pass locally against both the isolated deployed-version hotfix and the release branch. Frontend tests: 23 passed; typecheck passed. Clean CI and hosted deployment evidence is recorded below when complete. No browser was used and no real customer file was published.

## Acceptance

Pending hosted rollout and a fresh owner-sent image, WhatsApp voice note and PDF. Provider-supplied media references must be present in the newly received records; the corresponding chat cards must successfully load/play/download. Old already-discarded references are not recovered by a UI refresh alone.
