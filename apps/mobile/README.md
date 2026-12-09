# Billing Clerk for iOS

Billing Clerk’s native iOS app is an Expo/React Native client for the existing
multi-tenant Billing Clerk backend.

The current frontend is a transitional Phase 1 shell. Its TMA-derived styling is
not the accepted mobile design foundation and will be replaced only after the
complete Driver Today, Loads, Load Details, and Vehicle Inspection screens pass
the Phase 2 visual gate.

## Run locally

```bash
npm install
npm run typecheck
npm test
npm run prebuild:ios
npm run ios
```

The development build starts in a local, clearly labeled demo workspace so role
scope and navigation can be reviewed without production credentials. Set
`EXPO_PUBLIC_DEMO_MODE=false` for real authentication.

Copy `.env.example` to `.env.local` and set the API origin to the HTTPS Billing
Clerk deployment. On an iOS simulator, use the Mac’s reachable IP rather than
`localhost` when the API runs on another machine.

## Current product boundary

Phase 1 exposes only Today/Overview, Loads, and More. Money, Team, Inbox,
Earnings, Compliance, Reports, Payments, Settlements, and other role products
remain hidden until their real APIs and workflows exist. The target role
information architecture lives in
`docs/mobile/phase-1/ROLE_AND_NAVIGATION_SPEC.md`.

The API independently enforces tenant, driver, and capture scope. A driver
membership must resolve to exactly one active driver with the verified account
email or the API fails closed.

## Inspection durability

Camera evidence and signatures are copied into the app’s document directory.
SQLite-backed metadata records each item as queued, uploading, done, or failed.
Uploads run serially and retry failed items. A final signature is blocked until
all evidence is synced. The iOS Simulator has no camera hardware, so it exposes
an explicit Photos fallback; real evidence is still copied into durable storage.
No generated URI or sample image is accepted as transport evidence, including in
the development demo.

## Verification

```bash
npm run typecheck
npm run lint
npm test
npm run bundle:ios
npm run build:ios:device-release
```

The generated `ios/` project is intentionally ignored. The device gate runs
`expo prebuild --clean` on every invocation, then creates an arm64 archive and
exports it with Xcode's `release-testing` distribution method. The resulting
ad-hoc device artifact uses production APNs without becoming an App Store or
TestFlight build. Prebuild, archive, export, extraction, the verifier, and every
verifier subprocess have hard timeouts.
`bundle:ios` is only the fast Metro embedding check. The canonical device
Release gate is `build:ios:device-release`: it builds the signed arm64
`iphoneos` app and reads the approved API origin from the signed
`EXConstants.bundle/app.config`. Production runtime reads that same
`extra.releaseApiOrigin` through `expo-constants`; a missing, malformed, or
different value throws before the auth client can make a request. The verifier
also requires the compiled audited resolver contract and rejects the retired
JavaScript-string sentinel.

The origin threat model is signed Expo config plus an audited resolver. It
detects stale, misconfigured, or accidentally decoyed Release artifacts; it is
not a malicious-source dataflow proof. A hostile source change could rewrite
both runtime behavior and passive evidence, so source review and trusted build
inputs remain part of the release boundary.

The same gate attests the callback scheme, strict code signature, profile and
signed entitlement authorization (including provisioning-profile wildcard
semantics and the app’s least-privilege default keychain group), and the signing
leaf certificate’s SHA-256 match to the profile. It then replays both legs used
by `@better-auth/expo`: native Google sign-in and
`/api/auth/expo-authorization-proxy`. The pinned Google
client, PKCE/state shape, exact callback/scopes, proxy Location, and proxy
state cookie must all pass. Protected previews, missing proxy routes, HTML,
malformed OAuth, or untrusted signing evidence fail closed.
The physical-device gate is intentionally pinned to Apple team `N96KGK7V29`
and iPhone UDID `00008120-000E70C82240C01E`. Its embedded release-testing
profile must contain that device, production APNs, debugging disabled, no
TestFlight entitlement, and the exact
`N96KGK7V29.com.billingclerk.ios` application identifier. The command prints
the only `.app` path authorized for installation.

Run the gate from a normal macOS Terminal session. Provisioning-profile
decoding uses `/usr/bin/security cms` so the process needs ordinary keychain
access; a sandboxed runner can fail with a certificate-import error even when
the profile is valid.
