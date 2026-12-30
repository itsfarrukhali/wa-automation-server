# Workspace activation and WhatsApp activation

## Product decision

Completing the business profile, location, working hours and engagement preferences unlocks the workspace. WhatsApp setup is optional at that point. Step 5 offers **Set up WhatsApp later — open dashboard**. Customers and bookings can be managed before a messaging channel exists.

Workspace completion does not imply messaging activation. The backend keeps `onboardingComplete`, the optional step's completion, `whatsappSetupDeferredAt`, and the actual verified connection state distinct. Deferral does not create credentials, mark the business as WhatsApp-verified, or call Meta. A later verified connection clears the deferred marker. Existing ownership, consent, reply-window and provider validation remain enforced.

The dashboard shows the deferred connection state without blocking navigation. The inbox send control and campaign launch controls stay unavailable until the verified connection status is available. Settings retains an explicit advanced manual setup form for businesses that already have authorized Cloud API credentials. No non-functional Embedded Signup button or simulated delivery status is presented.

## Customer acquisition approach

1. Let visitors create a workspace and experience customer/booking management first. Explain that WhatsApp messaging needs a real authorized connection before promising automated messaging results.
2. For an assisted pilot, help customers use a legitimately authorized connection where available. Do not market manual ID/token entry as the final self-service experience or treat it as an exemption from Meta requirements.
3. For scalable public onboarding, integrate an eligible official provider path: Zario's reviewed Embedded Signup integration or an appropriate Solution Partner integration. Costs, permissions, business eligibility and account requirements need assessment before choosing a partner or committing spending.

Meta's Embedded Signup flow creates/collects customer assets and returns identifiers plus a token-exchange code to the provider integration. The customer uses the Meta flow; the intended experience does not ask every merchant to develop a new app. Public access for other businesses is governed by the relevant provider access/review requirements. See [Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/) and [Tech Providers](https://developers.facebook.com/docs/development/release/tech-providers/).

No conclusion about a Pakistani sole proprietor's verification eligibility, accepted tax documents or required premises is recorded here. Those are not established by the project code or the current session's account access. Evaluate the actual Meta account requirements before advising that a specific document is mandatory or that approval is impossible. Core product development and tenant-isolation acceptance do not require making that eligibility claim.

## Testing boundaries

Two verified staging owners can complete workspace setup and test tenant-scoped CRUD, notes and reporting without a phone number. This does not test live inbound/outbound traffic, provider receipts, real webhook routing, account review or Embedded Signup authorization. Those remain separate release acceptance items.

No new Facebook Page, Meta app, provider account or paid service was created for the current workspace/isolation tests. Production WhatsApp configuration remains unchanged. If live provider testing is undertaken later, use the official [Cloud API get-started flow](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started) and confirm the intended test assets/routing first.
