# Haulspan driver workflow: PTI schedules, broker apps and collections

Status: implementation authorized and in validation, 2026-09-11. This document
defines the implemented behavior; these changes are not yet deployed.
Baseline: wave 7 production commit `2f145c87`, TestFlight `2609.09.8`; source
discovery used `/private/tmp/haulspan-pti-visual-kit-0910` at `d5d2bc71`.

## Product decision

Keep three independent requirements: the driver's truck/trailer inspection,
condition inspections of the vehicles being transported, and collection of the
customer's payment. The driver sees the next relevant action, while the carrier
sets policy. Completing one requirement must never silently satisfy another.

The recommended first release combines server-enforced PTI scheduling, a
configured external-app workflow, and pickup/delivery collection obligations.
Provider APIs can automate document and status confirmation later; they are not
a prerequisite for reducing duplicate driver work.

## 1. A PTI ends when its scheduled report is completed

Default: optional, one routine report per driver and assigned rig per carrier
calendar day. A rig is the truck plus its trailer assignment. After submission,
Today reads **Completed today · [time] · Truck [unit]** with **View report**.
It must not automatically present a second Post-trip inspection as still due.
An unfinished report offers Resume; signed unsent work offers Sync status.

The baseline investigation found two contributors to the endless flow: Today
offered PreTrip and then PostTrip; the server deduplicated request IDs but had no
scheduled-occurrence uniqueness. These findings do not establish which phone path
the owner encountered. This implementation addresses both.

Carrier settings separate requirement level from schedule:

| Setting | Recommended meaning |
| --- | --- |
| Optional | Driver can complete the scheduled report; overdue status does not block load work |
| Required | An outstanding applicable report gates the relevant work action, with a recorded office exception path |
| Daily | One routine occurrence per carrier calendar day on which the driver works |
| Every other day | A two-calendar-day period anchored to the policy effective date; evaluated when work begins, not a rolling phone timer |
| Weekly | An explicit weekday and carrier timezone; due at the first work after that boundary if unsatisfied |
| Before loading | An occurrence for the pickup stop/loading operation, prompted on arrival and checked before Picked up |
| After unloading | An occurrence for the delivery stop/unloading operation, prompted after Delivered and required before administrative closeout |

A carrier can combine a routine schedule with event requirements. An event
requirement intentionally allows another report at that event; it is not an
unlimited restart of the daily task. Several VINs handled in the same configured
loading operation should not generate one rig PTI per VIN. Different operations
must not be silently combined. A report can satisfy both a routine and event
requirement only when its timing, rig and scope satisfy both.

Use a persisted carrier timezone, policy version and period/event identity.
Changing the phone timezone must not create another daily slot. A server lock
and database constraint protect each occurrence across two devices and fresh
request IDs. Preserve conflicting offline signed evidence and show the accepted
report; do not silently discard or rewrite the second device's record.

Keep **Report a new defect**, **Changed truck/trailer**, and **Inspection after
repair** as explicit additional-report reasons. A daily limit must never prevent
reporting a new unsafe condition. A different driver/rig must not inherit another
combination's completed badge. Post-trip remains available when scheduled or
explicitly requested; it is not an automatic second daily requirement.

The schedule controls Haulspan's reporting workflow. Under U.S. federal rules,
drivers must establish safe operating condition before driving; configurable
weekly reporting does not make that duty weekly. Applicable defect reports and
repair/review duties remain independent. The rules also provide exceptions to
reporting and a no-defect report exception, so the product must not advertise one
generic schedule as legal compliance for every carrier.
[49 CFR 396.13](https://www.ecfr.gov/current/title-49/subtitle-B/chapter-III/subchapter-B/part-396/section-396.13),
[49 CFR 396.11](https://www.ecfr.gov/current/title-49/subtitle-B/chapter-III/subchapter-B/part-396/section-396.11).

### Time, location and archive

- Record started, completed and actual signature-capture times, plus independent
  server receipt time. Persist timezone and applicable service date. Offline
  signing must not be relabeled as occurring when synchronization finishes.
- Capture a fresh foreground GPS fix at signing: coordinates, accuracy, fix time
  and permission/acquisition outcome. Current last-known-only location is
  insufficient. Initial engineering candidates are a fix no older than two
  minutes, accuracy within 100 metres, and a bounded acquisition wait; validate
  those thresholds on real phones before choosing the final defaults.
- If location is unavailable, keep the report and show Location required or a
  recorded location exception. A driver must not self-certify a missing GPS stamp.
  Carrier-authorized exceptions remain visible and attributable. New defects can
  still be reported while location is unavailable.
- Report detail shows actual times, map/location quality, driver, rig, checklist,
  signature, photos and synchronization state. Device coordinates are captured
  evidence, not a claim that the location was independently verified.
- **Archive** hides an accepted report from the driver's ordinary history and is
  reversible. It preserves carrier access, search/export, occurrence completion,
  evidence and open defects. It cannot reset today's task or clear an unsafe rig.
  Signed pending work cannot be archived away before it synchronizes.
- **Void/correct** is a separate authorized, reasoned, audited operation. Archive
  must not reuse the existing Voided state. Applicable DVIR records and repair/
  review certifications require at least the federal three-month retention;
  longer carrier/claim retention and legal holds must remain effective.
  [49 CFR 396.11(a)(4)](https://www.ecfr.gov/current/title-49/subtitle-B/chapter-III/subchapter-B/part-396/section-396.11).

## 2. External inspection apps without duplicate Haulspan inspections

Configure a broker/customer default inside each carrier's Contact Book and allow
an explicit, authorized load-specific selection. The actual transport order's
requirements take priority. A name match or an AI-extracted sentence may suggest a
provider; it must not automatically grant an inspection exemption.

| Broker or load source | Initial provider selection | Verification basis |
| --- | --- | --- |
| Ready Logistics | Central Dispatch carrier app | [Ready Logistics carrier page](https://www.readylogistics.com/carriers) |
| CarsArrive | CarsArrive Plus | [Publisher's iOS listing](https://apps.apple.com/us/app/carsarrive-plus/id1566419386), [Android listing](https://play.google.com/store/apps/details?id=com.openlane.mobile.carsarriveplus) |
| SuperDispatch loads | Super Dispatch | [Official driver guide](https://superdispatch.com/blog/guide/how-to-use-the-driver-app/) |
| ACERTUS | VINlocity Carrier | [Carrier inspection process](https://cdn.vehichaul.com/help/acertus/acertus-claims-process-23-6-14.pdf), [iOS](https://apps.apple.com/us/app/vinlocity-carrier/id1486653323), [Android](https://play.google.com/store/apps/details?id=com.backupparachute.vinlocity.carrier) |
| Carpool Logistics | Carpool driver app | [Official carrier page](https://carpoollogistics.com/carriers/) |
| Montway | Ship.Cars Driver ePOD | [Montway carrier page](https://www.montway.com/carrier-network) |

These are initial configured mappings, not claims that every load bearing those
names universally requires the app. Central Dispatch explicitly supports
shipper-requested inspections, so marketplace origin alone is not sufficient.
[Central Dispatch carrier app](https://www.centraldispatch.com/features/carrier-app).

Resolve and snapshot provider, required phases, external order reference and
policy version on the dispatched load. A broker rename or later settings change
must not silently change a driver workflow already in progress. Dispatch can
correct a mapping through an audited change; a driver cannot turn inspections off.

For an external-app load, the main Haulspan actions are:

**Arrived at pickup → Picked up → Arrived at delivery → Delivered**

At the relevant stop, show **Inspections in [app]** and **Open [app]**, with the
external order reference and Copy VIN/reference. Use verified provider links for
the phone's platform; use the correct App Store/Google Play listing when the app
is absent or no supported launch link is available. A store link does not prove
that the app is installed, and a working general app link does not prove a
load-specific deep link exists. Do not invent URL schemes or promise automatic
opening of the exact load for all six providers. Central Dispatch documents
dispatch links opening its app, with web fallback.
[Central Dispatch dispatch links](https://www.centraldispatch.com/resources/accept-decline-dispatches-cd-mobile-app).

Haulspan does not require its own cargo photos, VIN scan or customer signature in
this mode. It must not manufacture those records to bypass today's server gates.
Assignment, rig safety, payment requirements and real movement history remain.
Mixed-broker Trips resolve inspection mode per load/vehicle movement.

Activate external mode only for clients that support the new workflow and for
eligible new work. Preserve existing in-progress load policy during rollout.
An audited mode change on active work needs explicit reconciliation of signed
inspections and queued commands; it cannot silently invalidate or discard them.
The API and mobile capability/version contract must coordinate this cutover.

After Delivered, show one clear question:

> Did you complete and submit the required pickup and delivery inspections for
> all [N] vehicles in [app]?

Responses: **Yes, submitted**, **Not yet — open [app]**, **Couldn't complete**.
The last option records a reason for the office. Save the question as a durable
task so killing the app, working offline or switching screens cannot erase it.
Record actor, affected vehicles/phases, event and receipt times, and location
quality. A correction is an audited amendment, not an overwritten answer.

Physical delivery and evidence completion are separate facts. An unanswered or
negative response leaves evidence follow-up pending; it must not erase a real
delivery or invent an inspection. The office sees **Driver confirmed** separately
from **Broker document received/verified**. Opening or returning from another app
must never automatically select Yes. Automatic completion requires a supported
provider API/webhook and authorization; none is currently established here.

Support real external BOL/POD attachments or imports for invoicing and claims.
Today those gates recognize Haulspan inspection rows, so skipping native cargo
inspection without this document path would strand some delivered loads at
billing. A driver's Yes is not a signed BOL or independently verified proof.

## 3. Collect the correct amount at the correct stop

| Collection timing | Driver sees | Confirmation point |
| --- | --- | --- |
| COP | Collect $[amount] at pickup | Pickup arrival banner, then collection outcome when marking Picked up |
| COD | Collect $[amount] at delivery | Delivery arrival banner, then collection outcome when marking Delivered |
| Split pickup/delivery | Separate remaining amount for each stage | Each corresponding stop; never ask for the full total twice |
| Billing/prepaid | No driver collection task unless an explicit remaining obligation exists | Normal workflow |

Show the actual contractual amount, payer and accepted method, not an assumed
gross load price. Cash, cashier's check or another authorized method follow the
order. Unknown amounts require office clarification rather than a fabricated $0.

Offer **Collected**, **Partially collected**, **Not collected**, and the existing
applicable **Paid to office/other authorized recipient** outcomes. Capture amount,
method, event/receipt times and optional receipt/reference. A missing or partial
collection creates a visible office follow-up. Stop completion cannot silently
skip the collection question, including on external-app loads.

Recommended exception policy, pending the owner's answer: preserve the actual
pickup/delivery event and flag unpaid money for the office. Do not trap the
driver in a false physical status. If the carrier chooses stricter control,
require office approval before administrative closeout. Any physical instruction
about withholding/releasing the vehicle comes from the transport agreement and
carrier policy, not an invented app rule.

Driver-reported collection and office-verified accounting remain separate. A
Collected tap must not automatically settle accounts, post a bank payment or
deduct wages. This is consistent with Ship.Cars' documented separation between
driver collection and office payment verification/archiving.
[Ship.Cars payment tracking](https://help.ship.cars/en/articles/1816948-tracking-your-order-payments).

Extend existing durable COD reports instead of building a parallel cash system.
Introduce explicit pickup/delivery obligations and remaining amounts using
integer cents and `src/lib/money.ts`. Audit all BILL/COD eligibility checks before
adding COP; a new string must not accidentally enter invoice/dunning or be
collected again by an older client's delivery-only logic. Preserve historical
COD behavior through an explicit compatibility path and minimum-client rules.
Reported, pending-sync and verified amounts must not be subtracted twice.
Validate amount against outcome: None means zero, Full matches the current due
amount, and Partial leaves a real balance. Office review belongs to the existing
financial roles; amendments invalidate review of the prior report revision.

## Mobile and carrier experience

Keep the existing Haulspan visual foundation, with light mode as the primary
acceptance reference. Today has a completed/due rig-inspection row and a load's
next action. Load details show inspection provider and collection instructions
near that action. A completed PTI should reduce work on screen. Required money
and evidence questions should be one ordered closeout sheet, not a stack of
competing pop-ups. Large text must preserve all instructions and controls.

Carrier screens expose PTI schedule/requirement/timezone, broker inspection
provider defaults, per-load requirements, due collection amounts, and exception
queues. Payment verification and inspection-document review remain attributable
office actions. Archive is presentation/record management, not a safety or
accounting transition.

## Implementation order and acceptance

1. PTI policy and evidence: one occurrence, Resume/View report, fresh location,
   report detail and reversible archive. Preserve new-defect reporting. Test
   two phones, offline conflicts, changed rigs, midnight/DST, archived completion
   and policy changes while signed work is pending.
2. External workflow: provider catalog and load policy snapshots, the four real
   server-supported actions, platform launch/store fallback, durable delivery
   question and external document path. Cover direct loads, Trips, TMA and
   invoicing; test mixed providers and partial/missing vehicles.
3. Collections: explicit stage/amount, COP and COD prompts in both inspection
   modes, durable reports and an actual office verification action. Test partial
   payments, changed terms, duplicate taps, retries, final-vehicle handling and
   reassignment. A COP receipt must never become a second COD request.

Before release, verify every advertised external launch on an actual iPhone and
Android device, with app installed and absent. Verify the complete driver journey
and backend enforcement, including offline recovery. No generic external-app
opening or driver attestation should be advertised as a provider integration.

## Engineering discovery pointers

- PTI prompt/guard: `apps/mobile/src/screens/pti-today-card.tsx`,
  `src/pti/use-pti-draft.ts`, `src/screens/pti-review-screen.tsx` within mobile.
- PTI authority/history: `src/lib/pti.ts`, `pti-queries.ts`, `pti-settings.ts`,
  `pti-day.ts`, `pti-projection.ts`; existing store is keyed by inspection type
  and must support distinct event occurrences.
- Cargo authority: `src/lib/mobile/workflow-contract.ts`, `workflow-server.ts`,
  `inspection-gate.ts`, `load-custody-gate.ts`, `src/lib/trips/execute.ts`, and TMA
  start/deliver routes. External mode cannot be a UI-only bypass.
- Provider identity: tenant-scoped `Customer.id`; `Load.customerName` is display
  copy, not policy authority. A structured source-platform identity is missing.
- Documents: `src/lib/invoice-gate.ts` needs actual external evidence support.
- Collections: `src/lib/mobile/cod-server.ts` and finance contracts
  distinguish field reports from settlement authority. COP was absent from the
  baseline BILL/COD vocabulary; this change adds it with an explicit due amount.
- The collection review panel and authenticated review writer now supply the
  office acknowledgement path missing from the baseline. Review never creates a
  payment or settles a balance.

## Alternatives considered

| Approach | Tradeoff |
| --- | --- |
| UI-only daily cap and external-app links | Smallest change, but leaves server bypasses, duplicate offline work and broken billing evidence; unsuitable for the requested behavior |
| Shared policies, real external workflow, durable confirmations and collections | Recommended: solves the driver experience with enforceable rules and works before provider integrations exist |
| Full provider APIs before changing the driver workflow | Stronger automatic verification where supported, but provider access/contracts are unconfirmed and would delay the immediate improvements |

Unpaid COP/COD reports preserve physical movement with office follow-up. A driver
must report full, partial or no collection before the relevant movement; an office
approval is not required to record the physical event. These are the implementation
defaults following the owner's instruction to begin, not a claim that this change
has been deployed.
