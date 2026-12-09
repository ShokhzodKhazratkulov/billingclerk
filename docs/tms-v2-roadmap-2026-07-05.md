# Exago (BillingClerk) — TMS v2 Roadmap & Product Thesis

**Date:** 2026-07-05 · **Commit:** `ca55d3d`
**Grounding:** code-graded money loop (read-only trace, file:line cited) + web-grounded competitive research (Super Dispatch, Ship.Cars, Central Dispatch, RunBuggy) + buyer lens (1–50-truck owner-operator). Companion to [`prelaunch-audit-2026-07-05.md`](./prelaunch-audit-2026-07-05.md).

---

## Positioning (one line)

The only car-haul TMS that closes the money loop — rate-con to reconciled payment — with the settlement engine no competitor ships and AR/reconciliation agents nobody else has. **eBOL is the ticket in the door; the money loop is why they stay.**

---

## The money loop, graded link by link

Traced in real code. Grades = completeness of the link as built, not code quality (which is high throughout). The loop is genuinely connected end-to-end. Three of five links have a manual gap at the human handoff that sends the owner back to typing.

| Link | Grade | State | Highest-leverage improvement |
|------|-------|-------|------------------------------|
| 1 · AI rate-con ingestion | **B−** | Gemini parse (25 fields, temp 0, fallback chain, 22s abort) → web path pre-fills a form the human reviews 100%; telegram path fully autonomous | Ship the `needsReview` money-verify the schema already promises — cheap second pass on grossRate/VIN/loadNumber, flag disagreement, queue it. Closes the trust gap forcing 100% human review. |
| 2 · Dispatch | **B+** | Most complete link. Week board + kanban; `claimCents`/POD hooks already reserved in schema | None inside dispatch — the leverage is **eBOL v1**, which plugs into those reserved hooks. |
| 3 · Invoicing + AR dunning | **C+** | Numbered invoices that age; daily cron buckets by days-to-due, drafts per-broker reminders. But **invoice is created and never auto-leaves the building**; "auto-dun" only works for hand-entered broker AP emails | Email the invoice PDF to the broker at generation + auto-capture broker email from the rate-con during ingestion. This is exactly where the "closed loop" claim breaks today. |
| 4 · Driver settlements | **A−** | **Crown jewel.** Per-driver statement engine on integer-cents core; deduction plans, recurring deductions, void-reversal, concurrency guards. Nothing in the category ships this | Driver-facing statement delivery (email / planned app) — the artifact is finished and correct, it just doesn't reach the driver automatically. Then seed common deductions at driver-create. |
| 5 · QBO sync | **B−** | One-line-item invoice mirror + Balance-based payment read-back. Correct in shape, shallow in depth | Map a real QBO Item/ItemRef and verify against a live sandbox realm — without it the headline "QBO reconcile" degrades to nothing on many production orgs. |

**Read:** the settlement engine and `money.ts` are the widest gap between this product and every competitor. The soft underbelly is delivery — invoices and statements are correct but don't auto-leave the building. Every High/Medium money finding sits at the QBO and settlement edges, not the core. The core is sound.

---

## Competitive read (mid-2026, web-grounded)

- **Super Dispatch** — largest mindshare. Has mature QBO push (invoice push + paid-status mirror) — that link is NOT unique to us. SuperPay instant payouts (Oct 2025), Copart channel. Driver "Pay Reports" are basic, not a statement engine. **No AR auto-dunning, no AI rate-con parsing found.** Complaints: clunky mobile app, slow photo uploads, weak support — their field layer is moat AND soft spot. ~$55/mo paid tier.
- **Ship.Cars (SmartHaul)** — ops/AI-focused, $39/mo per driver. Flagship = **AI damage inspection** (claims 60% inspection-time cut — the only concrete AI claim in the set, unverified). No QBO/AR/settlement found.
- **Central Dispatch (Cox)** — dominant loadboard, NOT accounting. Shipped **Price Check Plus** (May 2026, ML pricing recs) — first real AI. Dual-subscription pattern (CD for loads + separate TMS for money) is the confirmed norm. ~$99–199/mo.
- **RunBuggy** — broader (OEM/enterprise). Hitch TMS: automated transporter payments, eBOL, GPS. No QBO sync / AI rate-con parse found.

**Category state:** document parsing + auto-settlements are now **table stakes** (Alvys, Truckbase, Ditat, CarShipIO). Winning frame is "AI teammate," not "AI replacement." The two highest-value car-haul agents run on data we already have and appear on no competitor's shipped roadmap.

**Buyer lens (blocks purchase vs. looks-bad-on-a-chart):**
- **eBOL/ePOD = blocks purchase.** Digital inspection w/ photos + signature is the entry ticket — framed as liability protection against false damage claims (legal, not convenience). No carrier on Super Dispatch or paper accepts a downgrade here. Without it the money-loop advantage converts zero switches.
- **Driver mobile app** — tied to the same gap (eBOL lives on the driver's phone). One blocking gap, not two.
- GPS, loadboard marketplace, factoring — real gaps but market-priced as separately-solved. Cost chart points, not deals. Factoring worth revisiting (same get-paid-faster nerve).

---

## Build order

### Phase 0 · Gate — close the launch blockers (before any new tenant)

The 11 Highs from the audit. Priority order:

1. **Multi-tenant isolation trio** — latent today, fires on tenant #2:
   - `drivers/documents` client-supplied `fileKey` cross-tenant IDOR → mint keys server-side (same fix pattern as the logoKey IDOR, not applied here)
   - `invitations` admin→owner escalation → owner-ceiling check mirroring members route
   - `settings` AppConfig gated only by same-org admin → platform-superadmin gate, or move global keys to env-only
2. **Money-edge correctness** — settlement double-finalize double-draw; QBO invoice double-push; QBO refresh-token rotation race; telegram-OCR silent $0 load; billing due-date silent no-op; settlement finalize/void stale caches
3. **Test the delicate money orchestration** — settlement void-reversal, invoice draft-guard, AR-dunning day-math — all unattended, all zero-coverage today

### Phase 1 · Unblock sales — eBOL v1 + mobile capture (the entry ticket)

- **eBOL v1** [table stakes] — LoadInspection model, driver-phone capture flow, photo + signature, signed-BOL PDF. ~70% of infra (storage, RLS, audit, print-PDF, mobile) exists; new build = signature pad + damage diagram + capture flow. Plugs into dispatch's reserved POD hooks. Est ~1wk v1 (photos+sig+PDF, defer damage diagram), 2–3wk full.
- **Close the delivery gap** — ships alongside eBOL, cheap + high-leverage: auto-email invoice PDF to broker at generation; auto-capture broker email from rate-con; auto-deliver driver statement. Turns "closed money loop" from mostly-true into true.

### Phase 2 · Win the AI age — agents that RUN ops (differentiation nobody ships)

- **AR collections agent — risk-tuned, not calendar-tuned** [no competitor has this] — extends the existing invoice-aging engine: escalate dunning by broker payment-history risk, not day-count. Data (invoices, aging, payment history) all present.
- **Reconciliation exception agent** [no competitor has this] — auto-flag + explain QBO reconciliation mismatches tuned to freight patterns (partial payments, broker short-pays, factoring deductions). Data (settlements, invoices, QBO sync) all present.
- **Rate-con provenance layer** [cheap, high trust] — highlight source span per extracted field (Ditat's pattern). Direct answer to the Phase-0 ingestion trust gap.
- **eBOL AI damage analysis** — Ship.Cars' unverified 60% claim = a genuine differentiation opening if actually shipped on the Phase-1 photo infra.

### Phase 3 · Expand — monetizable adjacencies (once core + eBOL proven)

- **Factoring integration** [closest to the nerve] — same get-paid-faster nerve; first monetizable expansion to revisit.
- **Check-call automation (SMS first)** — the single most-cited dispatcher time sink (30%+ of the day). Start SMS/portal check-in — far less infra than voice AI.
- **Loadboard integration** — ingest/manage Central Dispatch loads (not a marketplace build) so the tool isn't a side app. Fit into the dual-subscription norm.

---

## Delivery model (per owner directive)

Each fix/feature = own branch → own PR → adversarial-review workflow → CI green → merge on green → owner smoke-tests after merge with a provided per-PR checklist. Money/auth/concurrency/migration changes get an adversarial review pass. Iron Law: no root-cause claim without a live observation.
