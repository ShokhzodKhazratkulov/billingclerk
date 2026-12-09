# Billing audit — email × bank × database (2026-08-03)

**Scope**: the unpaid book only — 136 open invoices, $71,770 gross, deliveries 2026-04-10 → 2026-08-04.
**Sources**: `jkxlogistics@gmail.com` (`[Gmail]/All Mail`, 5,204 messages since 2026-04-01),
Bank of America statement Jul 1–31 2026 (110 credits, $139,434.67, foots exactly),
prod Neon (1,486 invoices, org `org_default` JKX Logistics LLC).
**Posture**: read-only throughout — no DB writes, no IMAP flag or cursor writes, no cards, no bookings.

---

## Headline

**$23,284 across 41 open invoices has already been paid.** The payers' own remittance
documents say so, and the cash is visible in the July bank statement. These invoices are
still being chased.

| Payer | Open loads already paid | Amount | Evidence |
|---|---|---|---|
| Syngin Technology | 24 | $16,200.00 | 96 VENDPYMT vouchers, all cross-foot |
| Ready Logistics (Cox/Manheim) | 17 | $7,084.00 | 74 Cox remittance advices |
| **Total** | **41** | **$23,284.00** | |

That is 32% of the open book. Detail: `billing-audit-syngin-2026-08-03.md`,
`billing-audit-cox-2026-08-03.md`.

Corroborated independently by the bank statement — cash in versus what we booked as paid:

| Payer | July cash in | Booked Paid in July | Unexplained |
|---|---|---|---|
| Syngin Technology | $46,775.00 | $29,400.00 | **$17,375.00** |
| Cox / Manheim / Ready | $19,362.01 | $15,053.01 | **$4,309.00** |
| Preowned Auto | $4,687.00 | $0.00 | **$4,687.00** |
| ACV Auctions | $8,390.00 | $10,981.00 | −$2,591.00 (timing) |

The unexplained cash ($17,375 / $4,309) tracks the document-level findings ($16,200 / $7,084)
closely. Two independent sources agreeing is why this is stated as fact rather than a lead.

---

## Why the agent never caught this — three production defects

### D1 — every Syngin remittance is dropped before extraction (critical)

Syngin sends remittances from `system@sent-via.netsuite.com`, subject *"Payment Notification
From Syngin Technology LLC"*, empty body, `VENDPYMT<n>.pdf` attached. Oracle/NetSuite stamps
**`List-Unsubscribe`** on that mail. `isBulkMail` (gmail-poll.ts:318) treats that header as a
hard structural bulk marker:

```ts
if (hasHeader(mail, "list-unsubscribe")) return true;
```

The comment above it says *"a real remittance never carries these"* — false for anything sent
through NetSuite/Oracle Email Delivery. The payment-intent veto below it cannot rescue the
email because the hard markers are deliberately un-vetoable.

Measured: **96 of 96** Syngin payment notifications resolve to `tier=skip`, reason
*"bulk/marketing mail"*. The `syngin-vendpymt` adapter has never received a single one.

Fix direction: let a genuine `PAYMENT_INTENT_RE` hit veto the `List-Unsubscribe` kill when the
mail also carries a remittance-shaped attachment, or allowlist the NetSuite sending domain.

### D2 — the reference keys never collapse (high) — *the "10" prefix*

Syngin prints `10` + its order id (`10392442`). We store the same order zero-padded
(`00392442`). `normalizeRef` strips the Manheim/Syngin `10` pad → `392442`, but never strips
**leading zeros**, so `00392442` stays as-is and the two keys never meet.

So even after D1 is fixed, every Syngin line would still match nothing. Both defects have to
be fixed for the money path to work.

Fix direction: strip leading zeros in `normalizeRef` under the same under-strip length gate
already used for the `10` pad.

### D3 — both remittance adapters collapse a multi-row table into one line (high)

`VENDPYMT190392` lists **11 loads**; `dispatchAdapters` returns **1 line**, carrying the first
row's reference paired with the **batch total**:

| | Reference | Amount |
|---|---|---|
| adapter returned | `10397324` | **$6,600.00** (the batch total) |
| voucher actually says | `10397324` | $1,200.00 |

The Cox path fails the same way — it reads the **VIN** as the reference and the payment total
as the amount, which is why 286 extracted Cox lines matched nothing all window.

This is the more dangerous defect: had D1 and D2 been fixed alone, the agent would have
offered to book a $1,200 invoice as paid $6,600.

---

## Fixes applied (2026-08-03)

All four defects are fixed, with the two real documents committed to the golden corpus as
regression locks first (repo rule: the lock lands before the fix).

| # | Fix | Where |
|---|---|---|
| D1 | Narrow exemption from the hard bulk-marker kill: a payment-intent SUBJECT **plus** a remittance-shaped attachment re-admits at tier 2 (collection only — every downstream guard still runs). | `gmail-poll.ts` `isEspBorneRemittance` + `relevanceOf` |
| D2 | `normalizeRef` strips leading zeros under the same under-strip length gate as the "10" pad, so `00397324` and `10397324` collapse. Dashed/alphanumeric refs untouched — Montway keeps its zeros. | `normalize.ts` |
| D3 | Syngin adapter parses the real Transaction-Detail table: one draft per row, amount = the row's own last money column, printed TOTAL stamped as `statedTotalCents` for the line-sum cross-foot. New `cox-remittance-advice` adapter for Cox's body-borne advice. | `adapters/syngin-vendpymt.ts`, `adapters/cox-remittance-advice.ts` |
| D4 | Payer aliases `SYNGIN`↔`SYNGINTECHNOLOGY` and `CARSARRIVE`↔`CARSARRIVENETWORK`. | `normalize.ts` `PAYER_FAMILIES` |

**D4 was invisible until D1 was fixed** — no Syngin remittance had ever reached the matcher, so
nobody could see that the adapter's "Syngin" label never resolved to the customer "Syngin
Technology". With D1–D3 fixed it stranded 250 real remittance lines at payer-unresolved.

### Measured effect, same mailbox re-swept through the fixed pipeline

| | Before | After |
|---|---|---|
| Remittance lines extracted | 351 | 912 |
| Matcher `exact` | 1 | **41** |
| Matcher `already-paid` (correctly recognized) | 1 | 479 |
| Matcher `ambiguous` | 17 | 20 |
| Open invoices with a full three-signal match | 1 | **41 — $23,284.00** |

That $23,284 is reached **independently** by the production matcher and by the standalone
document parsers, which is why it is stated as fact rather than an estimate.

### Verification

`tsc` clean · full suite **5048 passed** (+ new regression tests for each defect) · golden corpus
172 passed · `npm run build` green · live re-probe of the real mailbox confirms tier-2 admission
and 11 per-row drafts per voucher.

Two caveats on the gate:
- `npm run lint` fails repo-wide with `could not find plugin "jsx-a11y"` — `eslint-plugin-jsx-a11y`
  is absent from `package.json` while the config references its rules. Pre-existing and unrelated
  to this change (the failure is config resolution, before any file is linted), but it means the
  lint leg of the ritual could not run.
- The build needed an unsandboxed run — Turbopack binds a port, which the sandbox denies.

### A data-quality finding this surfaced

The new zero-strip rule collides exactly one key across all 1,462 numbered loads, and it is a
**genuine duplicate**: loads `386523` and `00386523` are the same Syngin order (same VIN
`1FTBR3X88MKA59870`, same $800), both booked Paid $800 with delivery dates six days apart. That
looks like $800 of double-counted revenue. Left untouched — it needs an owner decision, not a
script. (A remittance hitting both rows resolves as `ambiguous`, never auto-booking, so the
matcher is safe meanwhile.)

## Bank-side findings, independent of email

Four open invoices where the broker stamped our own load number into the ACH addenda — cash
received, invoice never closed:

| Load | Broker | Status | Amount | Credit |
|---|---|---|---|---|
| 51735 | MBA Logistics LLC | Overdue | $500.00 | 07/24 `DES:51735` |
| 44562 | Dealer Direct Transportation | Pending | $550.00 | 07/31 `DES:44562` |
| CL64801 | Crestline Auto Transport | Pending | $600.00 | 07/29 `ID:CL64801` |
| 1043358 | Freight Tec Management | Sent | $700.00 | 07/24 `ID:1043358` |

Two ACV credits matched a unique subset of open ACV invoices (loads `15943983` + `15937697` =
$555.00 on 07/27; load `15961249` = $375.00 on 07/30).

**Preowned Auto** deserves a look: a single $4,687.00 ACH landed 07/24, nothing is booked paid
against them in July, and $3,200 of their invoices sit open.

---

## Limits of this audit — what it does *not* prove

- **The bank statement covers July only.** The open book spans April → August. Bank-side
  verdicts are asserted only inside 2026-07-01 → 2026-07-31; outside it, absence of a credit
  is not evidence of non-payment. Send April–June and August statements for full coverage.
- **No OCR/vision was run.** 212 collected emails have image or scanned-PDF attachments that
  the deterministic adapters cannot read. Production would send these to Bedrock; this audit
  flagged them rather than guessing.
- **3 Cox advices did not cross-foot** and were excluded rather than contribute partial rows
  (advices 62892308, 62922837, 62932833 — $1,175 of rows unread).
- **One Cox match is via VIN with mismatched invoice numbers** (load `10627738236` vs advice
  `10627735236` — a single transposed digit). Confirm that one by hand.
- **155 Syngin voucher rows ($83,050) and 8 Cox rows ($3,406) match no load** in the book.
  Most Syngin ones predate the book (2025 vouchers); the Cox ones are worth a look.

---

## Remaining work

1. **Book the 41 confirmed-paid invoices** ($23,284). The agent now surfaces all 41 as exact
   matches, so this can run through the normal recon review queue rather than by hand.
2. Resolve the `386523` / `00386523` duplicate load (above).
3. Chase **Preowned Auto** ($4,687 unattributed) and the two ACV subsets by hand.
4. Send April–June and August bank statements for full bank coverage.
5. Restore `npm run lint` (add `eslint-plugin-jsx-a11y` to `package.json`).
6. ~~Fix D1–D4~~ — done, see above.

## Reproducing

Scripts are read-only and live in `scripts/audit/` (build with esbuild into `.audit-build/`,
which is gitignored):

| Script | Purpose |
|---|---|
| `fetch-email-evidence.mts` | READ-ONLY IMAP sweep through the production relevance gate + adapters |
| `parse-bank-statement.mts` | BofA PDF → normalized credits, refuses to emit a ledger that does not foot |
| `reconcile-audit.mts` | email × DB × bank via the production `matchEvidence` |
| `syngin-vouchers.mts` | VENDPYMT vouchers → per-load rows, cross-footed |
| `cox-remittances.mts` | Cox remittance advices → per-invoice rows, cross-footed |
| `batch-attribute.mts` | subset-sum attribution for ref-less batch ACHs (unique solutions only) |
| `syngin-probe.mts` | demonstrates D1/D2/D3 against live mail |
