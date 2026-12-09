# Billing audit — email × bank × database (2026-08-07)

**Scope**: the unpaid book — 108 open invoices, $55,532 gross at start, deliveries 2026-04-10 → 2026-08-07.
**Sources**: `jkxlogistics@gmail.com` (`[Gmail]/All Mail`, 5,251 messages since 2026-04-01),
Bank of America statements Apr–Jul 2026 (358 credits, $478,293.15, all foot exactly),
prod Neon (org `org_default` JKX Logistics LLC).
**Posture**: evidence-first reconciliation — all channels against all invoices simultaneously.

---

## Headline

**$7,472 across 19 open invoices has been booked as Paid.** Double-confirmed: the production
matcher AND the payer's own remittance document agree on load number AND amount. Cash visible
in the July bank statement.

| Payer | Booked | Amount | Evidence |
|---|---|---|---|
| Syngin Technology | 13 | $4,100.00 | VENDPYMT190594 voucher (11 rows, cross-foots) |
| Ready Logistics (Cox/Manheim) | 6 | $3,372.00 | Cox remittance advices 19197775, 19178085 |
| **Total booked** | **19** | **$7,472.00** | |

---

## Remaining confirmed — manual action required

4 loads confirmed by email (adapter names load, amount equals invoice) but the bank channel
structurally cannot corroborate (ACV batches carry no load reference; Carsarrive doesn't
appear in BofA at all; no August bank statement yet).

| Load | Customer | Amount | Channel | Note |
|---|---|---|---|---|
| 16026850 | ACV Transportation | $600.00 | email | Payment Notification 00024124/381, Aug 5 |
| 16015009 | ACV Transportation | $575.00 | email | Payment Notification 00024124/381, Aug 5 |
| 22435453 | Carsarrive Network Inc. | $650.00 | email | CARSARRIVE payment, Aug 6 |
| 3376456 | Montway Auto Transport | $400.00 | email | "Payment processed for Order # 3376456", Aug 4 |
| **Subtotal** | | **$2,225.00** | | |

**Recommendation**: book these — the email explicitly names each load and amount. The second
channel is structurally unavailable for all four: ACV bank lines carry only batch IDs, Carsarrive
does not pay via BofA ACH at all, and no August bank statement exists yet. A future audit with
the August statement can corroborate Montway.

---

## Skipped — document only, no matcher confirmation

4 Ready Logistics loads appear in Cox remittance advice 19197775 but the production matcher did
not independently reach 'exact' (3 of 4 have zero email mentions; 1 has a batch-amount
mismatch).

| Load | Amount | Document ref | Why blocked |
|---|---|---|---|
| 1063310724 | $700.00 | COX-19197775 | No email mentions this load |
| 1063453552 | $600.00 | COX-19197775 | No email mentions this load |
| 1063302449 | $550.00 | COX-19197775 | No email mentions this load |
| 1062803290 | $700.00 | COX-19197775 | Batch $2,400 email ≠ $700 invoice |
| **Subtotal** | | **$2,550.00** | |

These have single-source document confirmation (the Cox remittance advice). The document names
each load and amounts match their invoices. The structural block: these loads do not appear in
any email the production matcher can find — possibly batch-payment emails from Cox that carry
a single total rather than per-load lines.

---

## STRONG — bank payer+amount but no load reference

| Load | Customer | Amount | Bank evidence |
|---|---|---|---|
| 1062849 | Freight Tec Management Group Inc. | $500.00 | eStmt_2026-06-30.pdf p.6 · Jun 26 — "FREIGHT TEC" $500 |

The bank credit matches payer and amount but the ACH carries no load reference. Freight Tec also
has 3 ePayManager remittance emails (blind-spot census) that the adapter cannot read — these
likely contain the load-level detail needed to confirm.

---

## Coverage gaps and blind spots

### Carsarrive = timing, not parser

The adapter works. It confirmed load 22435453 ($650). But the remaining 8 open Carsarrive loads
(22442393–22517045, Jul 17 – Aug 1 deliveries) have order numbers HIGHER than the latest payment
email. Carsarrive simply hasn't sent remittances for these yet. Wait for the next payment cycle.

### Payers with no email channel at all

The following open-book payers have NO emails in the mailbox — neither payment nor operational:
USA Cars Center, A Car 4 You LLC, Beacon Shipping Logistics, Automotive Avenues,
BUROV MOTORS LLC, Superior Quality Inc, Selden Motors, etc. (small brokers, $300–$1,200 each).

For these, the only possible evidence channels are:
- Bank statement (amount + payer name, no ref)
- Phone/manual confirmation
- Future email when payer sends one

### Bank statement limitation

Statements cover **April 1 – July 31 only**. 26 of 89 remaining open invoices were delivered in
August (after the statement window). No bank-side verdict is possible for those until the August
statement arrives.

### Blind-spot census findings (low priority)

| Sender | Emails | Issue | Open exposure |
|---|---|---|---|
| ePayManager (Freight Tec / Crestline) | 3 with attachments | Adapter can't read attachment format | $500 |
| Relay Payments (uShip) | 2 | Body not parsed | $0 (no open loads) |
| Cash App (Square) | 4 | "Payment sent" — no reference | $0 |
| Carpool Logistics | 4 | "New payment issued" — not parsed | $0 |
| **ACERTUS** | 23 | HTML-only body (NetSuite) | **$0** (all loads Paid) |

Only ePayManager has real open exposure ($500). All other blind-spot senders have zero open
balance — their emails are historic confirmations for already-booked loads.

---

## Post-booking state

| Metric | Before (start of audit) | After |
|---|---|---|
| Open invoices | 108 | 89 |
| Open AR | $55,532 | ~$48,060* |
| Confirmed booked | — | 19 ($7,472) |

*89 invoices at $52,060 includes new invoices added during the audit session.

---

## Remaining work

1. **Book the 4 email-confirmed loads** ($2,225) — owner manual confirmation or add
   ACV/Carsarrive/Montway document-parser paths to the book script.
2. **Investigate the 4 skipped Ready loads** ($2,550) — check if COX-19197775 advice alone is
   sufficient, or find the missing email.
3. **Fix ePayManager adapter** — 3 emails with PDF attachments for Freight Tec/Crestline. Would
   confirm the STRONG $500 bank match for load 1062849.
4. **Wait for Carsarrive payment cycle** — 8 loads ($3,370) will self-resolve when payer sends.
5. **Get August bank statement** — 26 Aug-delivered loads have no bank coverage.
6. **Run production matcher on the newly-extracted Syngin VENDPYMT190594** — the poller should
   now process this voucher live, confirming any remaining Syngin loads as they appear.

---

## Defects found: none new

The D1–D4 fixes from 2026-08-03 remain effective:
- 97 Syngin VENDPYMT vouchers parsed (561 rows, $297,710 total)
- 76 Cox remittance advices parsed (270 rows, $129,722 total)
- All cross-foot to their own stated totals
- The payer-alias expansion (D4) continues to resolve correctly

No new adapter failures, no new format changes, no regressions.

---

## Reproducing

All scripts from `scripts/audit/`, built into `.audit-build/` (gitignored):

```bash
# 1. Email sweep (read-only IMAP, ~5 min)
node .audit-build/fetch-emails.mjs --since=2026-04-01 --out=.audit-build/emails-2026-08-07.json

# 2. Bank statements (all 4 months)
node .audit-build/parse-bank.mjs --pdf=~/Downloads/JKX/eStmt_2026-04-30.pdf --out=.audit-build/bank-april-2026.json
node .audit-build/parse-bank.mjs --pdf="~/Downloads/JKX/eStmt_2026-05-29 (1).pdf" --out=.audit-build/bank-may-2026.json
node .audit-build/parse-bank.mjs --pdf=~/Downloads/JKX/eStmt_2026-06-30.pdf --out=.audit-build/bank-june-2026.json
node .audit-build/parse-bank.mjs --pdf=~/Downloads/eStmt_2026-07-31.pdf --out=.audit-build/bank-july-2026.json
# merge: node -e "..." → bank-all-2026.json

# 3. Full reconciliation
GMAIL_ORG_ID=org_default node .audit-build/reconcile-all.mjs \
  --emails=.audit-build/emails-2026-08-07.json --bank=.audit-build/bank-all-2026.json \
  --out=.audit-build/reconcile-report-2026-08-07.md --claims=.audit-build/reconcile-claims-2026-08-07.json

# 4. Document parsers
node .audit-build/syngin-vouchers.mjs --emails=... --out=...md --json=...json
node .audit-build/cox-remittances.mjs --emails=... --out=...md --json=...json

# 5. Book (dry-run without --execute)
GMAIL_ORG_ID=org_default node .audit-build/book-payments.mjs \
  --emails=... --syngin=...json --cox=...json --out=...json [--execute]
```

All evidence files written to `.audit-build/` (gitignored, not committed).
