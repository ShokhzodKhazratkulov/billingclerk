# Simulator gate — Driver PR 1 evidence

Every screenshot below is labelled with the six facts the handoff's evidence
requirement asks for: device, OS/runtime, appearance, text size, fixture, and
the commit the build came from.

## Environment

| Fact | Value |
|---|---|
| Device | iPhone 17 Pro (`687E5CCB-A1D9-48AE-B119-F1203DE34D6F`) |
| Runtime | iOS 26.5 (23F77) |
| Toolchain | Xcode 26.6 (17F113) |
| App | `com.billingclerk.ios`, build `2608.13.1`, Debug over Metro |
| Fixture | `EXPO_PUBLIC_DEMO_MODE=true` — Signal Lane Transport, driver Marcus, loads BC-10482 / BC-10491 |
| Fault harness | `EXPO_PUBLIC_PHASE5_QA=true` at bundle build time |
| Branch | `agent/haulspan-driver-correctness` |

`com.billingclerk.ios` is the protected technical identifier from the brand
rollout and is deliberately unchanged; the display name is Haulspan.

## Evidence

| # | File | Appearance | Text size | Commit | What it shows |
|---|---|---|---|---|---|
| 01 | `01-odometer-out-of-range.png` | Light | Large (default) | `168fd71` | 10,000,000 refused inline at the odometer with the bound named, and the bad value left on screen to correct. The previous code accepted it silently as a safe integer. |
| 02 | `02-photos-permission-prompt.png` | Light | Large | `168fd71` | The Photos permission prompt carries the Haulspan display name and a real purpose string. |
| 03 | `03-photos-permission-denied-recovery.png` | Light | Large | `168fd71` | Deny path: the refusal is named, an Open Settings recovery appears, and nothing is enqueued. |
| 04 | `04-duplicate-evidence-rejected.png` | Light | Large | `168fd71` | A byte-identical recapture of a required slot is refused. |
| 05 | `05-DEFECT-active-session-overline-clipped-axxxl-dark.png` | Dark | accessibility-XXXL | `168fd71` | **Defect found on device.** The session card overline truncated to "ACTIVE SE". |
| 06 | `06-active-session-overline-fixed-axxxl-dark.png` | Dark | accessibility-XXXL | `418a073` | Same screen after the fix: the label stacks below the signal bar and reads in full. |
| 07 | `07-driver-facts-axxxl-dark.png` | Dark | accessibility-XXXL | `418a073` | Driver fact strip: ACTIVE LOADS 2, ACTIVE PAY $1,332, COD DUE $1,150. This is the surface whose money rendered as an em dash when the strip matched metrics by label. |

## Measured, not observed on screen

After capturing one photo and then re-choosing the identical image, the app's
durable store on the device read:

```
evidence: [ { angle: "odometer", digest: "24fe87a508407a3ca5f19e81b7835f01",
              bytes: 2808983, status: "queued" } ]      // exactly one record
commands: [ upload-evidence x1 ]                        // exactly one command
odometer: 1000000                                       // the last VALID entry
```

and the evidence directory held exactly one file. Three things follow:

1. `File.md5` and `File.size` return real values on iOS 26.5. This was the
   make-or-break unknown for the integrity check — a null digest would have
   rejected every capture as unreadable.
2. The refused duplicate left no orphan; its durable copy was deleted.
3. The out-of-range odometer never reached storage, and survived a cold
   relaunch as the last valid value rather than as `null`.

## Runtime log inspection

Metro and app logs across the session contain no uncaught application errors,
no red screens, no missing-asset warnings, and no repeated mutations. The only
error present is the fault deliberately armed for this run:

```
ERROR [Error: Uncaught (in promise, id: 0)
       Error: Phase 5 QA: simulated durable storage write failure.]
```

Worth recording: it surfaced as an **uncaught promise rejection**. The capture
path handles a store-write failure and cleans up after it, but the write that
consumed this one-shot fault did not. That path is untouched by this PR and the
fault is unreachable unless `EXPO_PUBLIC_PHASE5_QA=true` was set at bundle build
time, so it is logged here rather than fixed under this change.

## Rows not run, and why

- **Orientation** — `app.json` sets `orientation: "default"`, so the app does
  rotate and this is a real row. It could not be driven from this session:
  rotating the Simulator needs a keystroke, and sending keystrokes requires
  macOS Accessibility permission this process does not hold
  (`osascript is not allowed to send keystrokes (1002)`). Rotate manually with
  Cmd+Left / Cmd+Right, or grant Accessibility to the terminal.
- **Notification overlay** — not driven; same input limitation.
- **Keyboard avoidance** — partially observed. The odometer field stayed
  reachable and editable with the number pad up, but this was not exercised
  across every form.
- **Camera** — excluded by the owner, who is testing it on hardware. The
  Simulator has no camera; the Photos-library path was used instead, which
  exercises the same `enqueuePhoto` code.
- **Physical device** — still open, tracked in `PHYSICAL_DEVICE_GATE.md`.
