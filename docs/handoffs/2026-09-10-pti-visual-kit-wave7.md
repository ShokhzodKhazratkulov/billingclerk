# Hand-off — 2026-09-10 · PTI visual kit and mobile wave 7

**Current status:** the API is deployed and Haulspan 2609.09.8 has finished Apple
processing, with access for the existing Team (Expo) internal TestFlight group.
Android preview versionCode 10 passed signature/package verification. See
[verified release status](#verified-release-status-2026-09-11-utc).

Implementation began in `mobile/pti-visual-kit-0910`, based on `origin/main` at
`1c026ee3`, in `/private/tmp/haulspan-pti-visual-kit-0910`. Status statements in the
implementation, authorization and first-build sections below are historical
snapshots; the verified release section records the subsequent cutover.

## Owner direction and visual contract

The owner supplied `/Users/usaid/Documents/Haulspan/PTI-visual-kit.zip`, said
“go,” required properly aligned images that match the mobile app, and clarified:
**“Light mode is the primary mode.”** Light mode is the acceptance reference for
composition, spacing, contrast and screenshots; dark mode remains a secondary
compatibility surface. This does not force the entire app into a different theme.

The 30 authored PNGs were copied byte-for-byte into `apps/mobile/assets/pti/`.
Their black/blue/gray treatment is preserved; blue identifies the inspected part.
Use the existing mobile foundation and
[composition spec](../mobile/launch-readiness-2026-09-08/COMPOSITION_SPEC.md):
18pt text gutter, flat rows, existing typography and control radii. The referenced
`~/usta-cafe/tma/app/src/styles/tokens.css` was absent on this machine; do not claim
that file was inspected or that this wave changes Haulspan's palette.

- Five zone heroes and the walk map use a centered frame, at most 240pt wide,
  with the actual `2048 / 1365` aspect ratio and `contentFit="contain"`.
- Nineteen item illustrations occupy a consistent 96pt column with a 12pt gap.
  Narrow phones and accessibility text sizes stack illustration and copy.
- Instructional help is not line-clamped. The large-text footer retains its
  intrinsic height and keeps the primary action and Back reachable.
- Light backing preserves the authored dark ink in either theme. Large artwork
  uses the house control radius; small status marks do not gain extra cards.
- Pass, defect, critical and photo illustrations accompany text. Unanswered and
  N/A items never acquire a Pass mark. A minor defect retains a repair mark even
  when the rig remains safe to operate. The submission acknowledgement screen
  continues to derive success from sync state.
- The five-zone map appears only for the exact supported sequence. Unknown,
  custom and older item keys retain their text without an invented illustration.
  `style_anchor.png` is a reference asset, not a screen decoration.

The static asset registry and verification script check exact template coverage,
filenames, uniqueness, PNG decoding and framing. The EAS post-install hook runs
asset verification for both platforms, so assets are checked on the actual build
path as well as locally.

## Camera and evidence behavior

`CameraEvidenceCapture` now offers **Take photo** as the primary action on a
physical phone. Photos becomes available when camera permission is denied or the
native camera reports a supported unavailability error. The Simulator explicitly
offers Photos because it has no camera hardware. Permission refusal exposes Open
Settings; cancellation is quiet. A synchronous in-flight guard prevents rapid taps
from opening multiple pickers or saving the same capture twice.

Capture awaits native selection, downscaling/re-encoding and the durable save.
Failure to re-encode retains the original. A save failure stays visible and is not
misreported as missing camera hardware. The shared capture component also serves
vehicle-condition evidence; its permission/cancel/save behavior has focused tests.
The iOS camera usage sentence now includes inspection defects; release identifiers
were not changed.

The defect sheet limits capture to four photos per item; the durable store and
server enforce 60 per inspection. The defect sheet
shows thumbnails and explicit Remove/Fix photo actions. Removal commits the draft
and matching queued-command change before unlinking the file. A failed store write
keeps the only photo copy. Signed-state and global-cap checks read the durable
draft, so an old screen snapshot cannot bypass them.

## Default-ON policy and atomic submission

The organization setting is `pti.requireDefectPhoto` in `OrgConfig`. A missing or
invalid value means **required**; only the literal stored value `false` disables
the rule. Corrupt keys remain visible to administrators. The Company settings
section reads/writes `/api/settings/pti`, through the existing admin role gate,
tenant transaction and audit trail. The setting itself needs no schema change; the recovery fence below has its own migration.

`/api/mobile/v1/pti/today` supplies the policy to the app; an absent field defaults
to required. The defect sheet, zone progression and review/signing gates require
item-scoped evidence for every Fail when policy is ON. Carried-forward defects
follow the same rule. The server reads the policy again inside the submit
transaction, under the same policy lock used by settings writes.

The initial multipart request carries `photos` as JSON:

```json
[{"sectionKey":"walk_around","itemKey":"tires","clientMutationId":"<stable-photo-request-id>","fileField":"photo_0"}]
```

Each manifest entry has its actual file part. The photo request ID is the same
`commandRequestId('upload-photo', draft.clientMutationId, photo.id)` used by the
existing late-upload command. Once the initial request commits, queued photo
uploads replay those rows instead of creating duplicates. The late-upload
transport retains its prior behavior, including draining evidence for inspections
accepted by older server builds; new byte-aware preparation is scoped to initial
submission.

The server rejects unknown item keys, duplicate manifest IDs/fields, missing or
extra files and client-supplied storage pointers. Photos on valid Pass/N/A items
remain acceptable retained evidence; only Fail requires coverage. Shared limits
are 10MiB per photo, 4,000,000 bytes for the entire streamed multipart body, and 60 photos.
The client counts actual UTF-8 string fields (including the photo manifest), counts the signature, and reserves another 256KiB for multipart headers. Small original images remain unchanged; larger images are prepared into cache derivatives within a fair per-photo allowance. The native JPEG steps are 1920px/0.8, 1600px/0.72, 1280px/0.65 and a 960px/0.6 floor. No original is overwritten, no image is upscaled, and failure to fit stops with an actionable repair error. Tests serialize the real Expo multipart body, including 19 defect photos and a 200-item Unicode-heavy checklist.
Server validation checks the declared format and actually decodes JPEG, PNG or
WebP with Sharp 0.34.5, sequentially and with a 40-megapixel input bound. Signature
PNG bytes are decoded too; magic bytes alone do not count as an image.

The route mints all storage keys before dispatching PUTs, uploads bytes before
opening the write transaction, and creates the inspection and nested `PtiPhoto`
rows atomically. Nested photos omit `orgId`; Prisma inherits it through the
composite parent relation (C-78). Existing accepted inspection replays are resolved
before policy and new image checks. Refusal and concurrent replay delete only
this request's unreferenced objects. After an ambiguous transaction failure, a
fresh scoped transaction reacquires the submit advisory lock and checks exact
persisted signature/photo keys. If ownership cannot be established because the
database is unavailable, cleanup is deferred with an observable error instead
of deleting potentially accepted evidence.

## Repair and rollout dependency

Initial preparation reads actual file bytes instead of trusting a `.jpg` name.
An unreadable file, unsupported original format, count/size overflow or server
evidence refusal has an explicit repair path. Before editing a signed report,
the phone POSTs its original mutation ID to `/api/mobile/v1/pti/reopen`.

Under the same submit advisory lock, the server either returns the accepted
inspection and actual photo receipts, or appends a `PtiSubmissionFence` with a
stable replacement mutation ID. The core writer checks that durable fence before
creating a report. An earlier request that finishes uploading later cannot then
commit the fenced ID. A lost recovery response can safely retry the same fence.
The new migration is `20260910233228_pti_submission_fence`; it forces tenant RLS,
uses an org/driver composite foreign key, and grants runtime SELECT/INSERT only.
Runtime UPDATE/DELETE/TRUNCATE are revoked, including CI bootstrap overrides.
Fences do not expire. New fence creation and its critical audit receipt commit or
roll back together; accepted and existing-fence replays do not duplicate the audit.

After the network response, native recovery checks the actor and the complete
local draft/command snapshot again inside the store mutation. An accepted receipt
acknowledges the unchanged report and only its matching photo commands. A fence
rotates to the server's replacement ID, rebuilds photo commands, retains answers
and all original files, clears the signature pointer and requires re-signing.
A failed local store write leaves the original state and can retry the stable
server response. Offline/error/ambiguous lookup never grants edit permission.
`photo_required`, `invalid_photos`, `request_too_large`, local preparation failures,
`http_413` and `submission_superseded` all use this guarded repair path.

The final review exposed the deployed ingress limit despite broader platform
capability claims: an unauthenticated 6,000,000-byte POST to the live PTI endpoint
returned 413 `FUNCTION_PAYLOAD_TOO_LARGE`; the 4,000,000-byte control reached the
app and returned 401 `Unauthorized`. Neither request was authenticated or wrote
a report. Evidence: `/private/tmp/pti-body-size-{probe,control}.{headers,response}`.
The current [Vercel limit documentation](https://vercel.com/docs/functions/limitations#request-body-size)
also lists 4.5MB. The implementation uses the measured 4MB allowance.

**Deployment needs a coordinated API/native cutover.** Enabling this API's default
ON against existing organizations makes an old client's Fail submission without
initial photo parts return `photo_required`, even if that client would have
uploaded photos afterward. Existing accepted replays still succeed; new all-Pass
submissions require no photos. The old binary does not contain this wave's repair
UI. Before deployment, settle the rollout sequence and compatibility setting for
organizations still using old clients. An explicit OFF can preserve their old
submission behavior during transition; turning it ON is a policy decision, not
an incidental release side effect. No compatibility setting was changed in
production during this work, and no deployment or TestFlight submission occurred.

Deploy the fence-aware API and migration, then drain requests executing an older
writer before distributing/enabling the new native recovery flow. Once a fence
has been issued, the minimum rollback API must still check fences; rolling back
to a writer that ignores them would allow a delayed old request to file after
the driver has started its replacement. Never purge these rows as temporary data.

## Verification before release (historical)

| Check | Result recorded for this wave |
| --- | --- |
| Root TypeScript, ESLint, LOC and Next build | Passed; lint has existing warnings, no errors |
| Root Vitest | 1,097 files / 10,185 tests passed; 142 files / 912 tests skipped |
| Focused server evidence/core/route suite | 98 initial evidence/core/route tests passed; final audit/reopen checks also passed and are included in the full suite |
| Real PostgreSQL 18.6 + Prisma + non-bypass `rls_app` | 25 tests passed, plus fresh migration/bootstrap replay: nested photo org inheritance, required/OFF policy, replay, exact-key recovery, rollback, tenant isolation, both fence lock orderings and immutable runtime ACLs |
| Final mobile gate | 217 files / 3,765 tests and 150 script checks passed |
| Final iOS bundle | Passed; 72 assets copied |
| Final Android bundle | Passed; 79 assets copied |
| Native review | Built-in review found aggregate ingress and ambiguous-retry defects; both were fixed. Independent final native/server review reported no remaining material findings. |
| Physical camera | **Not verified on a physical phone**; picker, permissions and save orchestration exercised with native-module test doubles |
| Production / TestFlight | Not deployed / not submitted in this wave |

The final mobile gate included a repaired source guard whose old text pattern
missed the newly strengthened review/signing condition; the rerun passed. The
initial PostgreSQL 17 exercise was preliminary only. The counted DB gate above
ran against PostgreSQL 18.6, matching the production major required by C-66.

Simulator captures live in
[the evidence directory](../mobile/pti-visual-kit-evidence-2026-09-10/):
`01-cab-light.png` (normal light composition and complete brake help),
`map-light.jpg` (expanded overview), `large-light.jpg` and `largeBack-light.jpg`
(large-text primary and Back), and `zone5-light.jpg` (final light securement zone,
retaken at 19:17 with complete instructional help). Additional final captures are
`zone5-instructions-light.jpg` (scrolled to show all three full instructions and
N/A), `zone5-dark-compatibility.jpg` (secondary dark-mode legibility with light
art backing, checked at 19:18), and `photo-required-light.jpg` (the empty required
photo field). The test Simulator was restored to light mode afterward. These prove visual layout;
they do not prove a physical shutter capture or a production submission.

Local log pointers: `/private/tmp/pti-wave7-root-tests-final.log`,
`pti-wave7-root-typecheck-final.log`, `pti-wave7-root-lint-final.log`,
`pti-wave7-root-build-final.log`, `pti-wave7-mobile-gate-release.log`,
`pti-wave7-ios-bundle-release.log`, `pti-wave7-android-bundle-release.log`,
`pti-fence-db-tests-final.log`, and `pti-fence-structural-bootstrap-test.log` (all under
`/private/tmp/`). The disposable PG18 gate listened on `127.0.0.1:55448`, database
`pti_wave7`, with local roles `pti_owner` and `rls_app`; no production credentials
were used.

Before release: choose the compatibility/cutover
sequence, build the native binary and drive camera permission → shutter → saved
thumbnail → failed-item enforcement → sign → accepted report on a physical
phone. Update this handoff with actual deployment and TestFlight identifiers only
after those actions occur. App Store Connect was subsequently checked during the rename request: wave 6
2609.9.7 is listed as Ready to Submit, assigned to Team (Expo), with one invite.
This is Apple's observed status, not a new submission by this wave.

Defects found and fixed in this work are recorded as D-2026-0910-42…50 in
[the defect log](../DEFECT_LOG.md). The foreign defect-log edit in the original
`/Users/usaid/Developer/BillingClerk` checkout was left untouched.

## Apple release name

The owner additionally requested the release name change from Billing Clerk to
Haulspan and connected App Store Connect. The App Information Name field already
showed Haulspan with a Saved state when access resumed; a reload confirmed the
persisted Haulspan name and the app selector also changed to Haulspan. The native
Expo display name and Xcode product name already use Haulspan. The existing Apple
app ID `6800949773`, bundle ID and signing continuity are preserved. No new binary
was submitted by this naming verification.

The TestFlight page was also opened and shows Haulspan in its app selector.
The local PostgreSQL 17/18 instances and this wave's Metro server were stopped
after verification; the isolated worktree and screenshot evidence are retained.

## Release authorization (historical)

The owner explicitly authorized the release after the old TMS-only mobile deferral
blocked the build-number edit: “I authorize the release. Please go ahead.” This
authorizes wave 7 API deployment and TestFlight distribution, including iOS build
2609.09.8 and Android preview versionCode 10. Keep the defect-photo default ON;
older clients must update before submitting failed inspections. Release execution
and exact cloud identifiers will be recorded after verification.

This release decision settles the earlier compatibility choice: the default stays
ON and older clients must update. The local release pins are now 2609.09.8 in
`app.json` and `verify-ios-signing-policy.mjs`, with Android versionCode 10;
the earlier unchanged-identifiers statement describes the implementation phase.
At this documentation checkpoint, main remains `1c026ee3` and the wave 7 native
builds, API deployment and submission are still pending. The old-writer drain,
fence-aware rollback requirement and physical-device camera check above remain
release obligations; authorization does not count as their verification.

## Release execution — first build attempt (historical)

PR #474 is open. Vercel preview `dpl_AFWj2uywuutXKMYBT7MfFusqt4PT` passed for
`6e956cfa`. Both first EAS builds failed before native compilation because the
mobile package omitted `@types/react-dom`; D-2026-0910-51 records the isolated
reproduction and fix. No TestFlight binary was submitted.

GitHub Actions run `34552871988` failed at startup with path `BuildFailed`, zero
jobs and zero check runs; GitHub refuses retry. The preceding five main-branch
runs show the same failure. The release workflow parses, all 26 shell blocks
pass syntax checks, and its parsed structure differs from baseline only by the
two intended fence-grant revocations. This is an inherited Actions availability
limitation, not a passing CI test result. Local verification and Vercel's actual
build result remain separately recorded.


## Verified release status (2026-09-11 UTC)

PR #474 merged as `2f145c87c0e72efe8f89a438ab6af628e02e9f69`; the production release
branch points to the same commit. Vercel `dpl_PmymF32uJvurSQUXiwjapjVRvPXo` became
READY at `02:24:13.196Z`, serving `www.haulspan.app`. Migration
`20260910233228_pti_submission_fence` applied at `02:21:02.539Z`. Live inspection
confirmed FORCE RLS, runtime role `rls_app` without superuser or BYPASSRLS, and
SELECT/INSERT privileges only; UPDATE, DELETE and TRUNCATE are denied.

The defect-photo default remains ON. Old writers were given at least 300 seconds
to drain before live QA and TestFlight submission. The `02:30:02Z` live check
returned settings 200 with the policy true; a Fail without a photo returned
`400 photo_required` and created zero inspections/photos. Two reopen calls
returned the same replacement ID and produced one fence and one audit receipt.
Cleanup removed both test sessions. The final census returned to all 32 baseline
organizations, with zero QA organizations, users, sessions, inspections, photos
or fences remaining. Any rollback must retain the fence-aware writer.

- **iOS:** EAS `7b16485d-445c-4997-b6e0-8f63c2f6b3d0` finished at `02:24:32.442Z`,
  build `2609.09.8`, from `b302da6f` (tree identical to the merge). The IPA guard
  passed App Store distribution, signed arm64, bundle `com.billingclerk.ios`,
  live Google authentication and `www.haulspan.app`. Reviewed source digest:
  `198c1cebecdc3109a3d2367e1342f6e730360e7e980d7157ee52bcaacbc75034`.
- **Submission:** EAS `5f21caa0-7108-44ae-b242-7074abb5f175` is FINISHED. Apple first
  showed Processing, then listed `2609.9.8` as Ready to Submit at `02:35Z`. Its
  build detail confirms Team (Expo), Internal, one tester with access. What to Test
  notes were saved for light-mode alignment, large text, physical camera,
  per-defect evidence, retry/repair and the Inbox keyboard. This is an internal
  TestFlight release; no public App Store release was performed.
- **Android:** EAS `0fa818f0-4b60-4cf9-955e-4c4f59947ae5`, preview versionCode `10`,
  finished at `02:32:33.759Z` from `b302da6f`. Android SDK verification passed APK
  signature scheme v2, package `com.haulspan.android`, label Haulspan, versionCode
  10 and versionName 1.0.0. This is an installable preview, not a Play Store release.

Downloaded artifact SHA-256 values:

- IPA: `998682edda053c4017f685404a8221fcc2cac7935b0e94b363e93c930ae8508a`.
- APK: `70b59229b4bed739c7782b66347de6672ccf76cba8c7c7141eeb6c9e24f3ba9c`.

The final mobile gate on retry 1 passed the same 217 files / 3,765 tests and 150
script checks. The inherited GitHub Actions startup failure remains a limitation,
not a passing CI result. Physical camera capture still needs the phone journey
recorded above. The original checkout's foreign five-line defect-log edit remains
untouched.

Release logs under `/private/tmp/`: `pti-wave7-live-smoke.log`,
`pti-wave7-prod-final-census.log`, `pti-wave7-prod-after.log`,
`pti-wave7-ios-artifact-verification.log`, `pti-wave7-ios-submission-status.log`,
`pti-wave7-android-artifact-signature.log` and `pti-wave7-android-artifact-metadata.log`.
