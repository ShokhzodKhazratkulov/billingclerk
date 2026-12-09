# Haulspan Google OAuth production setup

Google publishing status belongs to a Cloud project and is independent of a Vercel deployment. Haulspan has two distinct Google OAuth flows. Check the project for the flow being investigated.

| Flow | Google project | OAuth client | Application setting |
| --- | --- | --- | --- |
| Platform Google sign-in | `jkx-logistics` | Car-haul TMS, project number `527861060703` | `GOOGLE_CLIENT_ID` |
| Optional Gmail connection | `billingclerk` | BillingClerk Gmail OAuth, project number `396715931711` | `GMAIL_OAUTH_CLIENT_ID` |

The names of the existing Google projects and clients are technical identifiers. The approved consent-screen name is **Haulspan**. Do not rotate credentials or change callbacks as part of publishing the audience.

## Public information

- Homepage: `https://www.haulspan.app/about`
- Privacy: `https://www.haulspan.app/privacy`
- Terms: `https://www.haulspan.app/terms`
- Approved support and developer contact: `exadotllc@gmail.com`
- Preserve the authorized domains `haulspan.app` and `billing-clerk.vercel.app`.

The public information pages use the Haulspan identity and describe Exadot LLC as the operator. `/login` links to all three pages in server-rendered HTML. The proxy permits only those exact public paths; descendants, lookalikes, operational pages, and Gmail APIs retain their authentication boundary.

## Publish and verify

1. Verify the public URLs return their actual content without cookies or redirects to sign-in. Check their links and support contact.
2. Select the intended Google project and inspect its client. Match it to the application's actual OAuth request; do not infer Gmail status from the platform sign-in client.
3. In Google Auth Platform → Branding, set the app name and the verified public URLs. Save the configuration.
4. Declare the scopes already requested by that flow. Platform sign-in uses identity scopes; the Gmail implementation in `src/lib/gmail/oauth.ts` requests `openid`, email, and `https://www.googleapis.com/auth/gmail.modify`. Do not add unrelated scopes.
5. In Audience, publish the app and confirm the visible status is **In production**.
6. Inspect Branding and Verification centre independently. Gmail `gmail.modify` is a restricted scope. Production audience status does not establish Google branding/scope approval or remove an unverified-app warning by itself. Complete Google's actual verification requirements, including any requested evidence or security assessment.
7. Record the project, client, deployment, public-URL results, audience status, and verification status separately. Reconnect and exercise an authorized mailbox as a distinct user-journey check; changing a console setting alone is not proof of successful token refresh.

The owner's 2026-09-16 instructions authorize completing the prepared public content and production setup. Never substitute placeholder URLs or assert that a Google review passed before the Console confirms it.

## Observed Gmail verification status — 2026-09-25

The `billingclerk` project's Google Auth Platform shows verified branding and an external audience **In production**. Its `gmail.modify` data access is **not verified**. The Verification centre's submission form identifies three missing items: intended data usage, scope justification, and a YouTube demo showing the scope in use for every OAuth client assigned to this project. The audience shows 7 of 100 unverified users. Completing these fields and submitting for review is still required; publishing the audience did not remove the unverified-app warning. A real browser reconnect of the existing Family Fan mailbox reached that warning and stopped because automatic approval review requires specific authorization to pass it.

## Official references

- [Manage App Audience](https://support.google.com/cloud/answer/15549945?hl=en)
- [Manage OAuth App Branding](https://support.google.com/cloud/answer/15549049?hl=en)
- [Google OAuth policies](https://developers.google.com/identity/protocols/oauth2/policies)
- [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
