<!--
meta:
  contentType: Reference
  title: Decide when Haulspan is ready for rollout
  audience: Product owner, engineering, quality assurance, operations, and legal reviewers
contentPlan:
  goal: Decide whether a TMS-only Haulspan change can proceed without renaming stable contracts or implying mobile and legal approval.
  sections: Decision, source baseline, naming map, scope, occurrence inventory, asset provenance, open gates, verification, rollback.
  openQuestions: Trademark clearance, owned domain, final vector ownership, communications identity, legal issuer copy, store metadata, mobile timing, and signing approval.
-->

# Decide when Haulspan is ready for rollout

This reference records the approved Haulspan naming architecture, the BillingClerk compatibility boundary, the web transportation management system (TMS) scope, and every gate that still blocks a public launch. The decision is **go for a TMS-only implementation review and no-go for production promotion, domain cutover, store submission, or mobile work** until the applicable gates close.

## Use this record as the rollout authority

Use this record when you classify a legacy name, review a Haulspan change, or decide whether a release may advance. The source design handoff remains authoritative for visual direction, but this record narrows its implementation scope because the owner deferred all mobile work.

| Field | Recorded value |
| --- | --- |
| Content type | Reference |
| Goal | Decide whether a TMS-only Haulspan rollout is ready without changing compatibility contracts |
| Audience | Product owner, engineering, quality assurance, operations, and legal reviewers |
| Approved master brand | Haulspan |
| Approved web TMS name | Haulspan Command |
| Distributor and publisher | Exadot LLC |
| Current decision | TMS implementation review may proceed; production launch remains blocked |
| Mobile decision | Deferred in full; mobile is outside this rollout |

## Compare changes against the correct source baseline

The design review and implementation branch use different but related baselines. Keep both facts in review notes so pre-existing release work does not appear as Haulspan work.

- **Reviewed product-design base**: `main` at `643d45d68a283660109fcd5dc4f93168b67f172b`
- **Dedicated implementation branch**: `codex/haulspan-design-handoff`
- **Branch creation point**: `release/mobile-pti-push-20260812` at `5336567f9c13a6f93fe86714f2bcc9e3b0f626c1`
- **Relationship**: `5336567` descends from reviewed base `643d45d`
- **Pre-documentation checkpoint observed on 2026-08-13**: `99de3b4b0689fc0a176f4af069271a00921fe70f`
- **Required review base**: review the Haulspan and TMS diff against `5336567`, not directly against `643d45d`

Commits between `643d45d` and `5336567` include pre-existing TMS hardening and mobile release work. They are not part of this brand implementation. This documentation slice does not commit, push, deploy, or mutate cloud resources.

## Apply the approved public-name map

The public name depends on the surface. Do not invent a new suffix, abbreviation, or legal owner.

| Surface | Approved public value | Rule |
| --- | --- | --- |
| Master product | Haulspan | Pronounced HAWL-span |
| Ant Design web TMS | Haulspan Command | Use for web product chrome, metadata, login, and accessible product labels |
| Category descriptor | Car-haul operations | Use as supporting copy, not as the product name |
| Primary tagline | Every vehicle, from pickup to payment. | Use only where a tagline helps orientation |
| Endorsement | by Exadot | Limit to login, invitations, About, legal, and approved trust surfaces |
| Distributor and publisher | Exadot LLC | Use for legal publisher and distributor references |
| Repository lineage | `BillingClerk` | Keep as a technical and historical identifier, not public branding |
| Earlier working names | Decklane, DeckTally, Axlespan, Vinspan | Never ship as public alternatives |
| Mobile app | Existing mobile state | Do not apply Haulspan naming during this rollout |

The web rollout must not imply that a tenant is named Haulspan. Preserve each organization's configured name. Do not claim that Exadot or Exahauls personnel cannot access customer data until engineering controls, privacy terms, and operating procedures prove that statement.

## Keep the implemented rollout TMS-only

The branch implements Haulspan across the Ant Design web TMS. It does not authorize mobile, production, legal, domain, or store changes.

### TMS surfaces implemented on the branch

The implementation centralizes public values in the zero-server-import `src/brand/identity.ts` contract and applies them to these web surfaces:

- Browser metadata, route titles, login, not-found, invitation, and consent entry points
- Expanded and collapsed application-shell lockups, including removal of public `BC` monograms
- Onboarding, email workspace, report-export, Telegram, connector, invitation-email, and parser-context display copy
- The Resend sender is `Haulspan Command <notifications@haulspan.app>` on the verified `haulspan.app` domain since the owner's 2026-09-07 cutover (`RESEND_FROM`, Production); the sandbox fallback in `src/lib/email.ts` stays compatibility-gated for local/test use
- Web favicon, Kinetic Capacity mark exports, generated brand tokens, and the existing single Ant Design theme adapter

`src/brand/public-name-guard.test.ts` rejects new legacy public names in `src/**` and `e2e/**`. Its line-shaped allowlist documents deferred mobile values, Gmail label IDs, the mileage user agent, the compatibility-gated sandbox sender, non-rendered historical comments and fixtures, and the guard's own forbidden-name vocabulary.

### Mobile work deferred without exceptions

The owner deferred all mobile work. Keep these surfaces untouched:

- `apps/mobile/**`, including app configuration, source, tests, assets, permission copy, Maestro journeys, and release scripts
- Mobile-facing application programming interface (API) fallbacks and mobile identity copy outside `apps/mobile/**`
- Expo display name, slug, scheme, bundle identifier, runtime contract, release origin, icons, splash assets, and notifications
- Apple App Store and Google Play metadata, screenshots, review copy, signing, provisioning, and release submission
- Cross-platform tokens or generators that would change mobile output

Mobile continues to use its current public copy until the owner authorizes a separate mobile rollout. Do not describe the Haulspan rollout as complete while mobile remains deferred.

## Preserve stable technical and external-data identifiers

The rollout changes public presentation, not runtime identity. Preserve these identifiers exactly unless a separate migration includes compatibility tests and rollback steps:

| Contract | Preserved value or class |
| --- | --- |
| GitHub repository | `ums222/BillingClerk` |
| Root package | `billingclerk` |
| Mobile package | `@billingclerk/mobile` |
| Expo slug and scheme | `billing-clerk`, `billingclerk` |
| Legacy deep links | `billingclerk://` and `billingclerk` |
| iOS bundle identifier | `com.billingclerk.ios` |
| Production release origin | `https://billing-clerk.vercel.app` |
| Mobile runtime contract | `billingclerk-release-runtime-v1` |
| Ant Design cascading style sheet key | `bc` |
| Sidebar cookie | `bc:sidebar` |
| Gmail provider-label prefix | `BillingClerk/` until a mailbox-label migration is approved |
| Other contracts | Database names, Prisma models, API paths, environment variables, auth callbacks, storage keys, queue names, notification keys, analytics identifiers, and deployment project identifiers |

Preserve `BC-####` load-number fixtures and opaque IDs. Only user-facing brand monograms are candidates for replacement. Preserve existing external audit values, such as stored QuickBooks notes or Gmail labels, unless a migration defines whether to rename historical data, map it for display, or support both values.

## Classify the remaining legacy-name inventory

The pre-documentation inventory at `99de3b4` searched `Billing Clerk`, `BillingClerk`, `Decklane`, standalone `BC`, `billing-clerk`, and `billingclerk`. It found 858 token matches across 273 files. The standalone `BC` search is intentionally broad and includes load-number fixtures that are not brand copy.

| Token | Matches before this documentation change | Disposition |
| --- | ---: | --- |
| `BillingClerk` | 409 | Public TMS copy implemented; preserve technical lineage, provider keys, deferred mobile copy, tests, and history |
| `Billing Clerk` | 29 | Public TMS copy implemented; preserve historical records and deferred mobile copy |
| `billing-clerk` | 83 | Preserve deployment, database, Expo, and test contracts |
| `billingclerk` | 224 | Preserve package, scheme, runtime, and internal contract strings |
| Standalone `BC` | 113 | Replace only public monograms; preserve fixture load numbers and opaque IDs |
| `Decklane` | 0 in the repository | Keep legacy-labeled design screenshots out of public copy |

The file-level buckets are mutually exclusive by path and capture the required disposition:

| Bucket | Files | Disposition |
| --- | ---: | --- |
| `apps/mobile/**` | 102 | Deferred; root must verify the final diff contains no mobile implementation changes |
| `src/**` | 108 | Public TMS copy implemented; explicit technical, provider-key, fixture, and deferred-mobile values remain |
| `e2e/**` and `tests/**` | 13 | Public-copy expectations implemented; technical URLs, Gmail labels, and fixture IDs remain |
| `docs/**`, `README.md`, and migration plans | 31 | Update current naming authority only; preserve historical PR, audit, defect, and migration evidence |
| Tooling, config, scripts, and development-agent files | 19 | Preserve runtime identifiers; optional descriptive comments may adopt Haulspan later |

The implemented public TMS change includes these source groups:

- `src/app/*/layout.tsx`, `src/app/layout.tsx`, `src/app/agents/page.tsx`, `src/app/emails/page.tsx`, `src/app/login/page.tsx`, `src/app/not-found.tsx`, `src/app/accept-invite/page.tsx`, and `src/app/mcp/consent/page.tsx`
- `src/app/api/invitations/route.ts`
- `src/components/kit/app-shell/index.tsx`, `src/components/onboarding-checklist.tsx`, `src/components/email/*.tsx`, `src/components/mcp/consent-form.tsx`, and `src/components/settings/mcp-connections-section.tsx`
- `src/lib/ai/parse-document.ts`, `src/lib/ar-agent/run.ts`, `src/lib/email.ts`, `src/lib/report-email-shared.ts`, `src/lib/telegram/*.ts`, and visible connector errors in `src/lib/mcp/*.ts`

The preserved stable-contract set includes `package.json`, lockfiles, `.github/workflows/ci.yml`, `src/lib/app-url.ts`, `src/lib/auth-trusted-origins.ts`, `src/lib/gmail/types.ts`, `src/lib/mileage/index.ts`, the Ant key and sidebar cookie, mobile release contracts, and tests that pin those values. Historical documents keep their original names because rewriting them would corrupt evidence. This rollout record and `AGENTS.md` control new naming.

Use this command to refresh the inventory before each implementation review:

```bash
rg -n --hidden -g '!node_modules/**' -g '!.git/**' -g '!dist/**' \
  -g '!coverage/**' -g '!.next/**' -g '!playwright-report/**' \
  'Billing ?Clerk|BillingClerk|Decklane|\bBC\b|billing-clerk|billingclerk' .
```

Do not treat a lower raw count as proof of completion. The acceptance gate needs an explicit allowlist for technical contracts, deferred mobile files, external-data keys, fixtures, and historical evidence.

## Trace visual and source asset provenance

The design package supplied on 2026-08-13 is a review source, not a production asset license or trademark opinion. It was inspected from `/tmp/haulspan-handoff.aeRGBb/haulspan-codex-design-package`; that temporary path is not a repository dependency.

The package states that its images are high-resolution raster references. It does not establish creator identity, assignment of rights, trademark clearance, or a counsel-approved vector master. The branch includes faithful, raster-backed web Scalable Vector Graphics (SVG) exports from the approved reference for implementation and quality assurance. `public/brand/README.md` records the source digest, measured crop, regeneration commands, and implementation-derived status. These files are not the final owned vector master. Do not commit the package wholesale or improvise different mark geometry.

The Secure Hash Algorithm 256-bit (SHA-256) digests below identify the exact reviewed inputs:

| Package path | Dimensions or role | SHA-256 |
| --- | --- | --- |
| `README_FIRST.md` | Package instructions | `2b9100f3f771ace709919097f3f3d5314b99ec39af6ff0209fad0b004dff0207` |
| `HAULSPAN_PRODUCT_DESIGN_CODEX_HANDOFF.md` | Authoritative design handoff | `db95f3f2f44f75e35c74c0211c22f56119aaeec8e6fa6cc15746c8199b8d3400` |
| `assets/haulspan-capacity-mark-reference.png` | 512 × 128 transparent raster mark reference | `4fa25c88108ca6ddf513a388445b664adfb856e3f91651cf0eafaa4152515f57` |
| `assets/capacity-8-of-9-reference-only.png` | 900 × 100 capacity example; never production data | `3d2e4b336a9b82b8a3634d9bb00b7675d85fe1bd973feedbaba86d46e0724221` |
| `visual-reference/kinetic-capacity-selected-source-legacy-name.png` | 1487 × 1058 approved visual direction | `05c5d5596839baaaeff8a916962779663efd1df41392b3b07924dbaac27577ed` |
| `visual-reference/verified-desktop-implementation-legacy-name.jpg` | 1348 × 1024 desktop reference | `cab6c57184d358c2bf68f3401ce652eeedf98743079dddffb3487d5695c6e9a4` |
| `visual-reference/desktop-source-comparison-legacy-name.png` | 2974 × 698 desktop comparison | `3f2ee568d57179dfff15d004a57e916a8ca3339a0e95349031156a542c2d3b50` |
| `visual-reference/verified-mobile-implementation-legacy-name.jpg` | 393 × 936 deferred mobile reference | `12046b5ee4d3e70b096a22295535aff78dcd38af4375fc7f3fed32e2e1e27347` |
| `visual-reference/mobile-source-comparison-legacy-name.png` | 2974 × 360 deferred mobile comparison | `8199efe48323178c2d51038f8b0c61ebd61a7fdeff3bdeba46fc7b3c6155844e` |
| `prototype/src/App.jsx` | Visual interaction reference, not production architecture | `a342a241aaf02a6a8cb68041e01421e6132acf077887e306597e3693b239829c` |

Legacy names visible in reference screenshots have no naming authority. Use those images only for composition, hierarchy, density, palette, motif, and platform character. The approved public name is Haulspan.

## Keep launch gates open until evidence closes them

TMS implementation approval does not equal public-launch approval. Each gate needs a named owner and review evidence.

| Gate | Status | Evidence required before closure |
| --- | --- | --- |
| Professional name and trademark clearance | Open | United States Patent and Trademark Office, common-law, state/company-name, domain, social-handle, Apple App Store, and Google Play review by qualified counsel or an approved specialist |
| Domain ownership and cutover | **Closed 2026-09-07** | `haulspan.app` owned and live on Vercel; `NEXT_PUBLIC_APP_URL` / `BETTER_AUTH_URL` / `APP_URL` moved by the owner with the retired host kept in `BETTER_AUTH_TRUSTED_ORIGINS`; OAuth callbacks re-registered on the new host; code fallback in `src/lib/app-url.ts` follows (`technical-contracts.test.ts` pins it). Rollback = restore the three variables; the old host remains a Vercel alias |
| Final mark ownership | Open | Replace any implementation-derived SVG with an owned vector master, one-color and inverse masters, assignment or license evidence, small-size review, and legal approval |
| Web visual approval | Open | Product-owner review of the implemented TMS at required widths, both themes, reduced motion, keyboard navigation, and screen-reader labels |
| Communications identity | **Closed 2026-09-07 (owner ruling)** | Sender `notifications@haulspan.app` live with the domain verified in Resend (SPF + DKIM); DMARC and a deliverability check are recorded as the owner's follow-up, not a blocker; rollback = clear `RESEND_FROM` (delivery then fails closed, never the sandbox) |
| Invoice and settlement issuer copy | Open | Operations and legal approval that Exadot LLC remains the correct issuer and support contact |
| Carrier-data-separation claims | Open | Verified access controls, privacy terms, support procedures, and legal approval |
| Mobile public identity | Deferred | Separate owner authorization, mobile identity implementation, device quality assurance, and compatibility verification |
| Store listing and assets | Deferred and open | Cleared name, final owned icons, masking review, metadata, privacy disclosures, screenshots, and store review approval |
| Signing and release | Deferred and open | Approved Apple and Android signing identities, provisioning, attestation, reproducible release checks, and owner authorization |
| Production promotion | Open | Green repository gates, browser smoke evidence, owner approval, deployment record, and rollback readiness |

Do not file a trademark, submit a store build, change signing, or promote production under this documentation task. (The domain purchase and the sender address were executed by the owner on 2026-09-07; see the two closed gates above.)

## Verify the TMS implementation before rollout

The combined branch must verify the implemented public identity and prove that preserved contracts did not change. Root owns the final combined gates and browser acceptance. Record actual results and name unavailable checks.

### Source and compatibility checks

- [x] Compare the implementation diff against `5336567f9c13a6f93fe86714f2bcc9e3b0f626c1`
- [x] Confirm the diff contains no mobile files, mobile API fallbacks, store metadata, or signing changes
- [x] Confirm one central web identity source owns public values
- [x] Run `src/brand/public-name-guard.test.ts` and confirm no public TMS source displays BillingClerk, Billing Clerk, Decklane, or a `BC` monogram outside its explicit allowlist
- [x] Confirm the explicit technical, external-data, fixture, deferred-mobile, and historical allowlists account for every remaining match
- [x] Confirm package names, release origin, auth callbacks, deep links, API paths, CSS key, cookies, Gmail labels, database names, and runtime contracts are byte-for-byte unchanged
- [x] Confirm visible email sender changes passed communications review; otherwise leave sender display copy and addresses unchanged
- [x] Confirm no unverified data-separation or legal-ownership claim appears

### Repository gates

- [x] `npm run check:loc`
- [x] `npx tsc --noEmit`
- [x] `npm run lint`
- [ ] `npm test`
- [ ] `npm run build`
- [x] Targeted identity, metadata, compatibility-identifier, and legacy-name guard tests

Mobile checks are not part of this TMS-only phase because mobile files must not change. Run mobile regression checks only if the branch unexpectedly changes a shared contract that the mobile runtime consumes; such a change requires owner review before continuing.

### Browser smoke checks

- [ ] Login shows Haulspan, `Car-haul operations`, the approved tagline, and a restrained `by Exadot` endorsement
- [ ] Expanded navigation shows the approved Haulspan Command lockup without clipping
- [ ] Collapsed navigation uses the approved mark and exposes the accessible name `Haulspan Command`
- [ ] Mobile web drawer shows Haulspan naming; this is responsive web, not the deferred Expo app
- [ ] Dashboard, Dispatch, Jobs, Billing, Settlements, Emails, Reports, Customers, Drivers, Compliance, and Settings have correct document titles
- [ ] Invitation, not-found, consent, onboarding, Telegram, report email, and email-management display copy uses the approved map
- [ ] Light and dark modes meet contrast requirements, and product meaning does not depend on color
- [ ] Keyboard, focus, screen-reader, reduced-motion, and 1024 px, 1280 px, and 1440 px layout checks pass
- [ ] Authentication, invitations, Gmail, QuickBooks Online, Telegram links, report exports, and release URLs still resolve through preserved contracts
- [ ] The deployed preview passes the same journeys before any production promotion

## Roll back without renaming contracts

The documentation change is reversible by reverting `README.md`, `AGENTS.md`, the engineering-standards heading, and this record. The TMS implementation keeps rollback limited to centralized public identity values, generated token inputs, and approved asset references.

Never roll back or rename databases, packages, deep links, authentication callbacks, stored provider keys, release URLs, or mobile release contracts as part of a public-copy rollback. Those values remain stable throughout the Haulspan decision and implementation.

## Record the final rollout decision

Use this decision table at each review boundary:

| Decision | Current result |
| --- | --- |
| Documentation and naming-boundary record | Go |
| TMS-only implementation on the dedicated branch | Go for review |
| TMS preview deployment | Pending combined gates and browser acceptance |
| TMS production promotion | No-go until verification and owner approval |
| Public domain cutover | No-go until domain and callback gates close |
| Trademark filing or paid public launch | No-go until professional clearance |
| Mobile implementation or release | Deferred; no-go in this scope |
| App-store submission | Deferred; no-go in this scope |

The owner must approve the implemented web presentation and every remaining launch gate before production promotion. A green documentation review does not authorize deployment.
