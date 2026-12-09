# Driver onboarding repair — 2026-09-18

## Owner instruction

Fix driver authentication/onboarding and deploy the repair. Keep JKX Logistics LLC's production Resend delivery off. Do not send invitations, test emails, or other messages to external parties. Existing authorization to review, push, merge and deploy persists.

## Web repair

- Invitation management returns expiry and distinguishes Pending, Expired and Accepted.
- Team & Access defaults to **Copy link · no email**. The API's explicit `delivery: "link"` mode never invokes the email transport; existing callers that omit delivery retain their previous behavior and company suppression remains enforced in the shared transport.
- Driver account access separates actual membership from contact email, expired invitations and missing Google email. Already-linked drivers are rejected server-side when a second account invitation is attempted.
- The created link remains in the mounted form. Background query errors preserve that form and cached data with a visible retry warning. Revoked, accepted or replaced invitations stop displaying the old result once the list refreshes.
- The driver web landing offers the existing mobile URL scheme and explains using the same Google account after TestFlight installation. A TestFlight link alone does not grant company access.

## Evidence and validation

The authenticated production Team page showed an expired invitation as Pending; a company-scoped, read-only production check on September 18 confirmed the expiry. Six active drivers comprised two linked accounts and four unlinked profiles; two unlinked profiles had no contact email. Existing identity links were preserved, including links whose displayed person name differs from the driver profile name.

Local Node 24 / fresh PostgreSQL 18 gate: typecheck, lint, LOC, 11,418 tests passing (five skipped), and production build. Eleven browser checks cover the invitation form reset, expiry, link-only creation, rotation, recipient pre-OAuth page, revocation and interrupted background refresh, post-create read failure, later create failure, driver/email selection changes, replacement confirmation after read failure, and dismissing an older result during a pending creation. The first browser run used the wrong dialog role; it was corrected to the observed `alertdialog`, with no application change for that test error.

Built-in adversarial review found six form-state and async recovery issues across its passes; all confirmed findings were repaired and regression-tested. Dismiss no longer resets an active mutation, and creation has a synchronous re-entry guard. Release must still use the current final review, hosted CI, merged-tree checks and production smoke. Evidence is in `/private/tmp/haulspan-driver-auth-20260918/`; the final deployment report supersedes this pre-release handoff.

## Still requires actual native/provider verification

- Android versionCode 12 previously created a Google session but stayed on sign-in until relaunch. The exact cause remains unproven; this web repair does not claim to fix that native transition.
- The existing Android QA session has one saved inspection item. Sign-out correctly refuses until it is resolved. Preserve the item and original emulator; do not clear app data.
- The separate iPhone workflow QA simulator is running current source against production, with demo mode off. It is waiting at Google's private sign-in screen for the approved QA account. Only authentication/session presence booleans are logged; no credentials or tokens.
- App Store Connect requires private Apple sign-in before current TestFlight group/build readback. Do not create a public TestFlight URL from an app ID or notify testers.
- The owner was asked for the two missing driver Google email addresses. Do not invent identities or accept invitations on behalf of drivers.
- Pending final pickup submission was previously rejected by automatic approval review because of immutable signatures and operator notification. It remains unsubmitted under the no-outbound-message instruction. Pickup/delivery/collection end-to-end certification remains incomplete.

## Workspace

Implementation is isolated in `/private/tmp/haulspan-smoke-launch-20260914`, branch `codex/driver-onboarding-repair-20260918`. Preserve the primary checkout's existing uncommitted defect-log and mobile-plan edits. Temporary auth diagnostics in the ignored Expo dependency have been restored on disk; the already-running diagnostic Metro bundle remains loaded for the private sign-in check. Original backup: `/private/tmp/haulspan-driver-auth-20260918/expo-client-original.js`.
