# Incoming media placeholders: deployment mismatch

The local sender and UI used the media-capable release branch, but Meta's hosted callback still ran main commit `711e3e8` (deployed 2026-11-25). A read-only metadata inspection confirmed recent inbound image/audio/document records had `contentType: media` but no media object/reference. Outbound media had a provider reference and could load normally. This was not a missing play button alone: the original incoming media IDs had already been discarded.

## Targeted remedy

- Prepare `fix/incoming-media-webhook` from the exact live commit: persist bounded/sanitized media metadata in the webhook, add the corresponding schema fields and public realtime metadata, and keep provider IDs/hashes/URLs out of public JSON/events. No dependency, environment, pricing, database migration, scheduler or unrelated release changes.
- A correctly authenticated provider replay can repair a record missing its media reference; it must not repeat messages, interactions or automation side effects, or attach media to a foreign business.
- Keep the same replay repair in the main release branch for the later release.
- The frontend now recognizes legacy media placeholders and renders an unavailable-attachment card with a resend explanation. It cannot reconstruct discarded provider IDs. New image, voice and document messages must be resent after the hosted callback is updated.

## Verification

Five new tests exercise the signed HTTP webhook for images/voice/documents, unsigned denial, legacy replay/idempotency, foreign-business rejection, MIME/filename normalization and public metadata privacy. All pass locally against both the isolated deployed-version hotfix and the release branch. Frontend tests: 23 passed; typecheck passed. Clean Node 22 CI passed for the full deployed-version hotfix suite ([7715c51](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/53299574923)), the release backend ([0ceb0bd](https://github.com/itsfarrukhali/wa-automation-server/actions/runs/53299749099)) and the frontend ([c29838e](https://github.com/itsfarrukhali/wa-automation-client/actions/runs/53299587358)). No browser was used and no real customer file was published.

Only the six-file hotfix `7715c51` was fast-forwarded onto main, triggering the existing Free callback service's automatic deploy. Render deploy `dep-dcsf5tojo6nc73cauvbg` became **live at 2027-01-02 12:52:46 UTC**. The hosted `/api/health` returned HTTP 200/healthy afterward. No new resource or pricing/configuration/secret change was made; the remaining release features were not included in the hosted callback update.

## Acceptance

Hosted rollout and health verification are complete. The owner resent image/audio/PDF files after rollout; all three now have provider references. Real private download, MIME and integrity checks passed in memory for JPEG (40,755 bytes), Ogg audio (12,454 bytes) and PDF (199,817 bytes), without saving their contents. The owner confirmed image/voice work, but reported Chrome blocking the PDF preview.

The PDF issue was the preview iframe's `sandbox` attribute, which blocks Chrome's native PDF renderer. The preview now uses the browser's native PDF viewer with a private validated Blob URL and no iframe sandbox; non-Blob sources are refused, referrers are disabled and the new-tab fallback uses `noopener noreferrer`. Backend download authentication, attachment disposition, byte/MIME/hash checks and Blob cleanup remain intact. An actual component-render regression verifies this configuration, escaped titles and refusal of external/script URLs. Frontend tests: 24 passed, and [clean CI for the PDF fix passed](https://github.com/itsfarrukhali/wa-automation-client/actions/runs/53300464604). The owner confirmed the PDF now works as well.

The incoming media incident is accepted by the owner for image, audio and PDF. Old already-discarded references are not recovered by a UI refresh alone. Work then moved to quoted replies; see [INBOX_REPLY_QA.md](./INBOX_REPLY_QA.md). Its narrowly scoped realtime-context follow-up `fb8e2bb` is now live/healthy on the same Free callback service, preserving this media fix.
