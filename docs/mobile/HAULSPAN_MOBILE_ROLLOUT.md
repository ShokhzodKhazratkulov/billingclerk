<!--
meta:
  contentType: Reference
  title: Haulspan mobile brand rollout
  audience: Product owner, mobile engineering, quality assurance, release reviewers
contentPlan:
  goal: Record what the Expo app slice of the Haulspan / Kinetic Capacity rollout changed, what it deliberately preserved, and which gates remain open.
  sections: Scope, base branch, visual adapter, public surfaces, preserved identifiers, verification, open gates.
-->

# Haulspan mobile brand rollout

This record covers the **Expo iOS/Android** half of the approved Haulspan
identity and Kinetic Capacity visual system. The Ant Design web TMS half is a
separate change owned by a separate branch.

## Scope and base branch

| Field | Value |
| --- | --- |
| Base branch | `release/mobile-pti-push-20260812` (`5336567`) |
| Implementation branch | `agent/haulspan-mobile-brand` |
| Reviewed design base | `main` at `643d45d` |
| Public mobile name | `Haulspan` (no role suffix) |

The base is **not** `main`. `main` lacks the mobile release lineage that the two
existing TestFlight builds were produced from: it has
`enablePushNotifications: false`, no `ios.buildNumber`, no EAS project id, no
release provenance pin, and none of the PTI/push/signing hardening. Branching
the mobile brand work from `main` would have silently regressed the app. This
branch therefore stacks on the release branch, which descends from `main`.

## Shared foundation files

`design-tokens/haulspan.tokens.json`, `scripts/generate-brand-tokens.mjs`, and
`public/brand/haulspan-mark.png` are the **shared** Kinetic Capacity foundation.
They are also required by the web TMS change. Whichever branch lands first owns
them; the other rebases. They are byte-identical in both.

## Visual adapter

One token source reaches three adapters, but the shared generator emits only
the two web ones:

```text
design-tokens/haulspan.tokens.json
  -> scripts/generate-brand-tokens.mjs   (web only, owner-narrowed)
       -> src/theme/generated/brand-tokens.ts     (web TS)
       -> src/app/generated-brand-tokens.css      (web CSS)
  -> apps/mobile/scripts/sync-brand-tokens.mjs    (mobile-owned mirror)
       -> apps/mobile/src/design/generated/brand-tokens.ts   (mobile TS)
```

The mobile adapter originally added a third output to the shared generator. PR
#344 then landed `src/brand/technical-contracts.test.ts`, which asserts that
generator mentions neither `apps/mobile` nor a mobile output — the owner
narrowed it to web-only. That contract wins. Mobile now MIRRORS the web
TypeScript artifact byte-for-byte instead of extending the generator, so there
is still exactly one generator and one token source.

Metro cannot safely resolve across the monorepo boundary, which is why mobile
needs a copy rather than an import. Drift is caught from both sides: root `npm
run check:brand-tokens` covers the two web artifacts, `npm run
check:brand-tokens` inside `apps/mobile` covers the mirror, and
`apps/mobile/src/design/generated-tokens-sync.test.ts` asserts both the
byte-equality and that the shared generator stays web-only.

`apps/mobile/src/design/foundation.ts` now derives every colour role from those
tokens. Native semantics are unchanged: Expo Router, system typography, Dynamic
Type, the 4-point rhythm, 18-point gutters, 44pt iOS / 48dp Android minimum
targets, and 52pt primary controls all stay as they were.

### Brand accent is no longer a status colour

The legacy palette used one orange `safety` role for **both** the brand accent
and several status containers. Kinetic Capacity forbids that. The role was
renamed to `action` (Operational Cyan on light, Bright Cyan on Midnight), and
the sites where it was standing in for status were retargeted to independent
feedback roles:

| Surface | Before | After |
| --- | --- | --- |
| `FieldAlert` warning tone | brand container | `warningSoft` |
| Load delay/exception chip | brand container | `warningSoft` |
| COD badge | brand container | `warningSoft` |
| Notifications-disabled icon | brand container | `warningSoft` |
| Workflow "next required action" on Midnight | Operational Cyan | `instrumentAction` (Bright Cyan) with a legible glyph |

`FieldAction`'s primary tone changed from a Midnight fill to Operational Cyan,
which is the Kinetic Capacity primary action on the light operational canvas.

Two roles collapsed deliberately: Kinetic Capacity's light ramp defines exactly
two text tones (Ink, Slate), so the former third tone (`faint`) now resolves to
Slate. This **raises** tertiary meta text from roughly 2.9:1 to above 4.5:1. A
genuine third text tone would require extending the approved palette and is an
owner decision, not an implementation one.

## Public surfaces changed

- `app.json`: `expo.name` → `Haulspan`; camera, location, and photo permission
  copy; splash and adaptive-icon fields now use Midnight.
- Sign-in: approved slot mark, `Haulspan`, `Car-haul operations`, the primary
  tagline, and a restrained `by Exadot`. The previous truck glyph is removed —
  Kinetic Capacity forbids literal truck artwork as a mark.
- More/About: product row and footer via the identity module, plus the
  distributor notice.
- `app-provider` fallback profile and the mobile bootstrap route's fallback
  organization label. A tenant's configured organization name always wins.
- Maestro identity journeys updated in lockstep with the About copy.

Brand assets are composited from the **approved** mark
(`public/brand/haulspan-mark.png`, sha256 `4fa25c88…`) with its geometry
preserved. The mark is rendered from the shipped asset rather than redrawn, so
no new geometry is invented.

## Preserved exactly

Verified by test and by `expo config --type public`:

`billing-clerk` slug · `billingclerk` scheme · `com.billingclerk.ios` ·
`https://billing-clerk.vercel.app` · `billingclerk-release-runtime-v1` ·
EAS project `0eee2070-…` · `@billingclerk/mobile` ·
`BILLINGCLERK_DERIVED_DATA_PATH` · database names, API paths, auth callbacks,
storage keys, and notification payload keys.

The Xcode workspace/scheme/product name **does** change to `Haulspan`, because
`expo prebuild` derives it from a sanitised `expo.name`. That is a build
artefact name, not a shipped identifier; `build-ios-device-release.mjs` now
reads it from one constant.

### Release provenance pin

`app-provider.tsx` and `guided-inspection-camera-screen.tsx` are both inputs to
the reviewed release-origin digest, so the pin moved:

```text
5d13a60b798b6f16a0aa1341e04fa94d775664ed76ea7c2c18eb0d8af7363e27  (before)
1932e33cd5fb9184510b168f36950f9130e73719de5d630dd18f15aeeb5ff22f  (after)
```

Both `APPROVED_RELEASE_SOURCE_SHA256` and `extra.releaseOriginSourceSha256`
were updated together, and the full provenance review (every validator, then the
digest comparison) passes. This is a signed-release integrity control: it is
expected to move only alongside a reviewed source change.

## Open gates

- **Physical-iPhone execution evidence.** Apple Distribution signing is now
  available through Xcode's cloud-managed release-testing export. The canonical
  device build verifies production APNs, the exact registered iPhone, and the
  reviewed source/auth contract. The remaining gate is the recorded physical
  camera, offline replay, COD, GPS, and APNs journey—not signing access.
- **Final owned vector master and store icon masking QA.** The shipped assets
  are faithful composites of the approved raster reference, not a
  counsel-approved vector master.
- **Trademark clearance** and the other launch gates in the brand rollout record.
- **Android.** This change updates Android assets and tokens, but the device
  matrix in this pass was iOS Simulator only.
