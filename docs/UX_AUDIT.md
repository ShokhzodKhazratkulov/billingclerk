# BillingClerk UX Audit — Phase 0 (2026-07-14)

**Goal:** a 4-person office (1 dispatcher, 1 billing manager, 1 safety/compliance manager, 1 fleet manager) runs 10–15 trucks smoothly. Measure = operator throughput: screens/clicks/context-switches per daily job, data re-typed, dead ends.

**Method:** 54-agent code audit (9 area mappers → adversarial verification of every H/M claim → completeness critic), all claims cited to file:line, critic refutations spot-checked by hand. Click counts are code-derived; live prod walkthrough pending access (see Open Items).

**Verdict in one line:** dispatch + billing halves are genuinely strong (command palette, needs-attention dashboard, AI load ingestion, recon/AR agents, office Telegram bot); the safety/compliance persona has **no surface at all** despite the data layer existing; the fleet persona has **no data model at all**; and a cluster of high-value flows are one wiring step from done.

---

## Persona scoreboard

| Persona | Coverage today | Blocking issue |
|---|---|---|
| Dispatcher | **Good** — week-board (Excel-replacement), kanban, table, AI rate-con ingestion, inline assign/status | Driver events don't push back; no in-transit/delay declaration |
| Billing manager | **Good** — billing table, recon cards, AR agent, aging bar, QBO sync, bot `/unbilled` `/overdue` | No bulk invoicing, no resend/void, POD buried |
| Safety/compliance | **None** — no role, no nav item, no page, no dashboard tile | Data exists (`DriverDocument.expirationDate` indexed, `LoadInspection`) — UI absent |
| Fleet manager | **None** — no Truck entity in all 41 models | `truckNumber` is a free-text string on Driver |

A hidden fifth surface the office already has: the **office Telegram bot** (13 commands — `/today`, `/unbilled`, `/overdue`, `/invoice`, `/assign`, `/brokers` + daily digest). Several "missing" web affordances already exist there; web/bot parity is noted per finding.

---

## A. UX friction — confirmed, ranked (feature exists, flow too expensive)

Verification key: ✔ = adversarially confirmed as claimed; ◐ = confirmed but corrected (severity or framing changed by verifier/critic).

### A1. Exists-but-unwired (highest value ÷ effort — the code is already there)

| # | Finding | Today | Target | Evidence |
|---|---|---|---|---|
| 1 | ✔ **Driver deliver/checkin/sign events never push to office** — board is pull-only | Office refreshes manually to learn a car delivered | Call `notifyOperator()` (built, used elsewhere) from `tma/deliver`, `tma/checkin`, inspect-sign | H. `src/app/api/tma/deliver/route.ts`, `notify.ts` |
| 2 | ✔ **OCR money-disagreement flag is write-only** — `needsReview=true` loads are invisible | Wrong grossRate/VIN ships to invoice unseen | Surface a needs-review queue/filter chip (dashboard card or dispatch tab) | H (critic find). `upload/route.ts:117`, zero UI readers |
| 3 | ✔ **No bulk invoice generation** — N delivered loads = N clicks + N round-trips | ~10 clicks for a 10-load day | Wire existing `bulkActions` slot (today CSV-only) to batch POST | M. `billing-view.tsx:379-410` |
| 4 | ◐ **Check/ACH reference not exposed on mark-paid** — field exists (`Financials.paymentReference`), dialog lacks input | Check numbers tracked on sticky notes | Add one optional input to MarkPaidDialog | M. `schema.prisma:531`, `mark-paid-dialog.tsx` |
| 5 | ◐ **Expiring-documents data fully modeled, zero UI** — `expirationDate` indexed for exactly this | Impossible to see "what expires in 30 days" | `GET /api/drivers/documents/expiring` + dashboard tile | H (see A3). `schema.prisma:694-702` |
| 6 | ◐ **Statement delivery exists but no manual resend/download** — auto-email + PDF pipeline built | Re-sending a settlement = re-print | "Resend statement" action reusing `statement-email.ts` | L→M. verifier-corrected |

### A2. Invoice lifecycle (money-adjacent — adversarial review required in implementation)

| # | Finding | Today | Target |
|---|---|---|---|
| 7 | ◐ **No invoice RE-send** (first send is automatic + silent-skip on unverified email; no re-trigger exists anywhere, bot `/invoice` short-circuits) | Print → save PDF → personal email client | "Send/Resend invoice" on `/invoices/[loadId]` + send-status indicator (sent/skipped+why) |
| 8 | ✔ **No void/correct/reissue** — invoice number + PDF locked at generation; corrected data ≠ corrected PDF in broker's inbox, zero prompt to resend | Phone-call remediation, no audit trail | Admin-gated "Void & reissue" keeping old number for audit |
| 9 | ✔ **POD is not a first-class concept** — doc kinds are `ratecon`/`evidence` only; invoicing gated on status alone, ignores documents entirely | Invoice w/o POD identical to invoice with POD | `pod` doc kind + POD chip on board/billing rows + optional org toggle "warn/block invoice w/o POD" |
| 10 | ✔ **Documents buried**: row-click → drawer → scroll → expand collapsed section | 3+ clicks to see if POD exists, every load | Doc-count/POD chip in billing table Billing cell |

### A3. Safety/compliance surface (H-cluster — persona is homeless, data layer ready)

| # | Finding | Detail |
|---|---|---|
| 11 | ✔ **No fleet-wide expiring-docs view** — N drivers = N profile opens; structurally impossible to answer "what expires this month" | H |
| 12 | ✔ **No inspections index** — `/inspections/[id]` exists, list doesn't; damage reports findable only via per-load drawer | H/M |
| 13 | ✔ **No compliance nav/tile/badge** — zero ambient visibility, no role either (6 generic roles) | M |
| 14 | ✔ **No DOT-audit package export** — per-doc downloads only, manual assembly | H |
| 15 | ✔ **License data duplicated** Driver profile vs DriverDocument, no sync — silent drift | M |

→ One coherent fix: a `/compliance` page (expiring-docs list + inspections index + nav item + dashboard tile). All reads on existing tables.

### A4. Dispatcher loop

| # | Finding | Today | Target |
|---|---|---|---|
| 16 | ✔ **No driver "picked up / in-transit" action** — truck departs, system blind; dispatch flips manually; TMA has a buttonless dead-end state | Phone call + manual status edit | Driver-initiated transition mirroring `deliver/route.ts` atomic pattern |
| 17 | ✔ **No delay/exception declaration** — lateness inferred by color only, no reason ever recorded | Silent lateness | `Delayed` status or `delayReason` + board surfacing |
| 18 | ◐ **Manual load entry ~19 fields no prefill** (weakened: AI paste/drop ingestion is the primary path; manual = fallback) | ~21 interactions on fallback path | "Copy last load from this broker" prefill |
| 19 | ✔ **Cancel has no confirm/reason** (Delete has both) | Misclick = silent cancel | Confirm + reason, mirroring delete pattern |
| 20 | ✔ **No manual/phone check-in write path** — driver calls it in, office can't record it | Data lost or misfiled | Office-side check-in entry on load drawer |

### A5. AR/recon/billing polish

| # | Finding | Note |
|---|---|---|
| 21 | ◐ Morning AR triage spans 2 nav items — per-broker "agent queued" chip on customer rows closes it | M |
| 22 | ✔ Agent Inbox sidebar badge conflates agents' counts | M |
| 23 | ◐ No "delivered-not-billed" web preset (bot `/unbilled` exists — web parity) | M |
| 24 | ◐ Month-end shows outstanding only; no collected-$ figure | M |
| 25 | ◐ Recon evidence: no in-UI file upload (OCR pipeline exists server-side; email-forward intake exists) — narrow add | L/M |
| 26 | ✔ Broker contact card in load context read-only; two divergent broker-edit UIs with different fields | M ×2 |
| 27 | ✔ Job error text truncated to tooltip, unreachable on mobile, no copy | M |

### A6. Reports

| # | Finding | Note |
|---|---|---|
| 28 | ✔ Template load ≠ run — 2 extra clicks every recurring pull; auto-run on template load | M |
| 29 | ✔ No pre-seeded persona templates (weekly revenue, driver production) — blank query-builder start | L/M |
| 30 | ◐ Aging buckets absent in Reports builder (aging EXISTS in AR command center `ar-aging-bar.tsx` — cross-link or add dimension) | M, refuted-as-gap |
| 31 | ◐ Report delivery: local CSV only in web (email/Telegram channels already built — wiring) | M |

### A7. Shell / cross-cutting

| # | Finding | Note |
|---|---|---|
| 32 | ◐ Single generic dashboard for all personas (bot `/today` covers owner; safety/fleet still nothing) | M |
| 33 | ✔ Ops-status chip has no mobile entry point | M |
| 34 | ✔ No standalone invoices list (per-load action only) | L |

Plus 11 L-severity polish items (kept in workflow output, folded into phase work opportunistically).

---

## B. Capability gaps — new-feature scope, NOT in this UX effort

Sized and separated per the task charter. Approve separately.

1. **Fleet module** (largest): no Truck/Vehicle entity in all 41 models → truck status, maintenance schedule/cost, registration/inspection expiry, per-truck P&L all impossible. `truckNumber` = free-text on Driver. Prereq for fleet-manager persona AND for IFTA (below).
2. **Persona roles**: no safety or fleet role (6 generic roles); admin over-provisioning violates least-privilege.
3. **Driver exception channel**: no delay/breakdown/free-text report path from TMA driver → office (pairs with A4 but needs new TMA surface + routing).
4. **Damage-claims management**: `InspectionDamage` captured, `Load.claimCents` is a **dead column** (zero readers AND zero writers — critic-verified) → claims job absent end-to-end.
5. **COD cash reconciliation**: ~105/1272 loads are COD; no cash-collected tracking/recon surface.
6. **Company-level compliance docs**: insurance policy/authority/UCR/IRP renewals + COI/W-9 packet distribution — recurring safety-manager job, nothing modeled.
7. **IFTA/state-miles quarterly filing**: no per-state miles, no truck to file against (depends on #1).
8. **Factoring workflow**: QuickPay fee modeled; true factoring (invoice+POD packet to factor, NOA, factor remittance) absent.
9. **CSV/bulk broker import** (migration/onboarding).
10. **Scheduled reports** (web scheduling UI; delivery channels exist — cheap once A6 lands).

## Refuted / corrected during verification (do not re-litigate)

- "No per-broker aging anywhere" — **refuted**: `ar-aging-bar.tsx` renders Current/31-60/61-90/90+ with drill-down.
- "Print-to-PDF only statement path" — **refuted**: `statement-email.ts` + `statement-pdf.tsx` auto-email exists (residual: no manual resend, → A1#6).
- "Recon paste is only intake" — **refuted**: server-side OCR + email-forward intake exist (residual: no in-UI upload, → A5#25).
- "Reassignment may not re-settle driver pay" — **refuted**: `loads/route.ts:215-227` explicitly recomputes.
- "Summary mode silently excludes un-invoiced loads" — **refuted**: INNER JOIN excludes only loads with no Financials row (`report-aggregate.ts:190`).
- Check-ref gap **narrowed**: `Financials.paymentReference` exists; UI input missing (→ A1#4).
- Several nav-friction claims **weakened** by command palette + office bot (parity framing applied throughout).

---

## Proposed implementation phases (UX effort — after approval)

Each phase: full local gates (lint, check:loc ratchet, tsc, vitest, build) + before/after click-count re-measure; adversarial review on money-touching phases. One phase at a time.

- **P1 — Wire what exists** (low risk, high yield): notifyOperator on driver events (#1) · needs-review queue (#2) · bulk invoice via bulkActions (#3) · paymentReference input (#4) · statement resend (#6) · delivered-not-billed preset (#23) · agent chip on broker rows (#21).
- **P2 — Compliance home**: `/compliance` page = expiring-docs list + inspections index + nav + dashboard tile + DOT zip export (#5, #11-14) · license-field dedup (#15).
- **P3 — Dispatcher/driver loop**: TMA in-transit action (#16) · delay status+reason (#17) · cancel confirm (#19) · phone check-in (#20) · copy-last-load prefill (#18).
- **P4 — Invoice lifecycle** (adversarial review mandatory): send/resend + send-status (#7) · void & reissue (#8) · POD doc kind + chips + org gate (#9, #10).
- **P5 — Reports & polish**: template auto-run (#28) · seeded templates (#29) · aging cross-link (#30) · report email delivery (#31) · badge split (#22) · collected-$ (#24) · remaining M/L items.
- **B-scope**: separate proposal, fleet module first (unblocks 3 other gaps).

## Open items

- **Live walkthrough**: click counts are code-derived. To validate + screenshot: read-only access to prod (your logged-in session or a viewer credential). Not blocking P1.
- Raw audit data: `/private/tmp/claude-501/…/scratchpad/phase0-result.json` (54-agent output, all file:line citations).
