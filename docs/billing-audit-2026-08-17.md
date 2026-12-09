# Billing audit — archived email × database (2026-08-17)

**Scope**: the whole open book — 133 open invoices, **$71,831.10**, deliveries 2026-07-02 → 2026-08-17.
**Sources**: 1,066 archived `.eml` documents (every inbound email the production Gmail poller
stored in object storage since 2026-04-01), replayed through production's own pure pipeline; the
live production database (org `org_default`, JKX Logistics LLC).
**Bank statements: NONE.** No statement PDF was available on this machine, so **no invoice below
carries a bank-side verdict**. The owner is downloading April–August; a re-run will add that channel.
**Posture**: evidence-first — every channel against every open invoice at once, never payer by payer.
**Nothing has been booked.** The audit produced a review workbook; the money write waits on approval.

---

## Headline

**47 open invoices worth $23,700.00 have already been paid.** Each one is named — by load number
and by exact amount — in a remittance document the payer itself sent.

| Payer | Invoices | Amount | Documents |
|---|---|---|---|
| Syngin Technology | 21 | $11,200.00 | VENDPYMT ACH vouchers (PDF) |
| Ready Logistics | 10 | $5,750.00 | Cox "Separate Remittance Advice" + "Supplier Details Letter" |
| ACV Transportation / ACV Auctions / ACV Transportation LLC | 11 | $4,685.00 | ACV Payment Notifications |
| Carsarrive Network Inc. / CarsArrive Network | 5 | $2,065.00 | CARSARRIVE payment notices |
| **Total** | **47** | **$23,700.00** | |

**35** are confirmed by BOTH independent sources — production's own matcher (`matchEvidence`,
three signals: ref + payer + amount) replayed over the corpus, AND the payer's printed row.
**12** are payer-document-only, and only because the payer signal is structurally unresolvable:
ACV is carried under **three** Customer records (`ACV Transportation`, `ACV Transportation LLC`,
`ACV Auctions`) and CarsArrive under **two** (`Carsarrive Network Inc.`, `CarsArrive Network`), so
payer equality can never hold however good the document is.

Deliverable: **`~/Downloads/Billing-Review-2026-08-17.xlsx`** — Summary · Proposed Bookings (47,
each with the verbatim row the payer printed) · Still Open (86) · Follow Up · Seen Not Applied
(52 production evidence rows) · Evidence (message id, sender, subject, attachment, parser, row).

If every proposal is accepted the book goes **133 → 86 invoices, $71,831.10 → $48,131.10**.

---

## Why the money was invisible — measured, not inferred

### 1. The reasoning agent replaced the adapters, and it can only pick ONE load per email

`RECON_AGENT_ENABLED` is set in production. With that flag on, `processEmail` called
`agentIntakeEmail` **instead of** the deterministic adapter pipeline. The agent stamps **at most
one** grounded draft per email (it selects a single candidate load) and reads `mail.text` **only**.

A remittance is a batch. The production evidence rows say so in the agent's own words:

> *"This is a legitimate remittance advice from Syngin Technology LLC showing ACH payment of
> $3,800 for six loads … the email lists six distinct reference numbers and VINs, while only two
> candidates are provided; without visibility into the other four loads, no single candidate can
> be confidently selected."* — `PaymentEvidence` for `VENDPYMT191114`, status `unmatched`, amount NULL

> *"all seven candidate loads are brokered by Ready Logistics, not Cox Automotive; the payer is
> Cox Automotive, a different entity."* — Cox advice `19251007`, status `unmatched`, amount NULL

Measured today: **52 `PaymentEvidence` rows sit `unmatched`/`held`**, most carrying **no amount at
all**, while the same emails replayed through the deterministic adapters yield **165 remittance
lines** that resolve to 47 exact invoice matches. Syngin's voucher is a PDF attachment — invisible
to a `mail.text`-only reader — and Cox's letter is a CSV attachment.

**Fixed**: the agent is now the FALLBACK. Adapters run first over every blob (body, attachments,
OCR text) with the negative-document and noise vetoes unchanged; the agent runs only where they
comprehend nothing — prose remittances and formats no adapter knows, which is what it is good at.
Pinned by `gmail-poll-agent-routing.test.ts`. New defect class **C-48**.

### 2. A quoted reply of OUR OWN dunning email became a payment claim

Direct Connect Logistix replied to our past-due notice with *"5682436 paperwork was received 8/4.
Please check your triumph pay account"* — i.e. **not paid**. Outlook quoted our notice below it
under a `From:/Sent:/To:/Subject:` header block. `stripQuotedReply`'s docstring claimed that block
was one of its cut rules; **the code had no such rule**, so our own line `- Load 5682436: $450.00,
due Jul 17, 2026` reached the extractors and the free-text adapter turned it into a $450 payment.

This audit's first booking run had it in the list. It is a **C-16** defect on a guard: the Outlook
shape was described in a comment and never captured, so nothing measured it.

**Fixed**: `isOutlookHeaderBlock` cuts at a `From:` line corroborated by `Sent:`/`Date:` AND
`To:`/`Cc:`/`Subject:` within six lines; the real email is now a golden fixture asserting ZERO drafts.

### 3. The Cox "Supplier Details Letter" was parsed three ways wrong

The first REAL `cox-csv` document ever captured (every prior fixture came from a format
description). It broke the adapter three times over:

| What the document does | What the adapter did |
|---|---|
| its `Invoice Number` cell ends in a stray TAB | comma AND tab both treated as delimiters → 24 cells against a 23-cell header → every column from 8 on shifted, the ref landed on the VIN |
| carries seven amount-ish columns, batch `Payment Amount` first | took the first → stamped **$1,550.00, the whole ACH**, onto a $550.00 invoice and a $1,000.00 one alike |
| puts our load number in `Invoice Number`; `Work Order` is blank | recognised only `Work Order` as a join key |

**Fixed**: one delimiter per document, per-row paid amount preferred over any batch column,
invoice number accepted as a join key. The letter's rows now cross-foot to its own printed
$1,550.00. Corpus-wide effect: documents that cross-foot to their own printed total went
**10 → 27, with zero cross-foot failures**.

### 4. Two smaller blockers on the same path

- **The verbatim-amount guard rejected every CSV row whose previous cell ended in `.00`.** Its
  thousands-separator lookbehind read the `00` of `0.00,550.00` as a grouping digit, so Cox rows
  were stamped `amountUnverified` → capped at `ambiguous` → never auto-bookable. A thousands group
  never follows a decimal point; the lookbehind now says so. `1,550.00` still refuses to ground a
  fabricated `550.00`.
- **PII redaction broke delimited fixtures.** `redactPii` replaced `From CRANBERRY TWP PA 16066`
  with `Redacted, ST 00000` — *adding commas inside a CSV cell*, shifting columns and changing what
  the adapters read, which the module promises never to do. The harvest equivalence check caught it
  and refused to write the fixture. Replacements now preserve the delimiter count of the text they
  replace.

### 5. The audit's own sweeper was not the production pipeline

`fetch-email-evidence.mts` ran adapters straight on `extractBlobs` output, while production runs
them on `stripQuotedReply(text)` (`intake.ts` step 0). That parity gap is what let defect 2 above
reach a booking list at all, and the 2026-08-03 and 2026-08-07 audits ran on the same gap. Both
sweepers now strip exactly as intake does; the claims producer additionally refuses any document
sent by us and requires a verbatim printed row whose last money token equals the claim.

---

## What is still open, and what that does and does not mean

**86 invoices, $48,131.10.** For 84 of them no channel in this audit spoke at all. That is a
**coverage statement, not a verdict**:

- **No bank channel ran.** Statements for April–August were not available; ACH credits that carry
  no load reference can only be seen there.
- **The corpus is what production archived.** An email the poller never classified as relevant was
  never stored, so it cannot appear here. Only a live IMAP sweep can measure that gap, and the
  mailbox app-password lives in the production environment, not on this machine.
- **Several payers never send a remittance email at all** — USA Cars Center, A Car 4 You, Beacon
  Shipping, Automotive Avenues, BUROV MOTORS, Superior Quality, We Care School Trans and others.
  Cheque and mobile deposits carry no reference either.

### Needs a human

| Item | Amount | Why |
|---|---|---|
| Load 10636634557 (Ready Logistics) | invoice $550.00, Cox advice says $600.00 | genuine over-pay — never auto-booked |
| 8 remittance lines naming refs no load carries | — | payer paid against an order id we do not hold (or a load never entered) |
| 6 evidence rows naming no amount | — | production agent rows that identified a payment but no sum |

### Formats still unread (blind-spot census over the archived corpus)

7 payment-claiming emails from 5 senders yield nothing: **ACERTUS/Metrogistics** (`Payment
Notification 00009183/360` — $417.10 open with that payer, the only one with live exposure),
**ePayManager** (Crestline remittance PDF), **AutoHaulerX** (`AHX Load #129668 - Scheduled Payment
Notification`), **Cash App** and **Relay Payments** (both reference-free by construction).

### Observation, not a change

The injection pre-scan flags the captured DCL email on **zero-width character density (10)** — the
run of invisible padding Outlook inserts. It is benign, and the only consequence is a needs-review
downgrade on an email that yields zero drafts, so the tripwire was left exactly as its author
pinned it (skeptic tests B5a/B5b) and the verdict recorded in the fixture's manifest row instead.

---

## Gates

`tsc` clean · full `vitest` green except `src/components/payments-board.test.ts`, which **fails
identically at `HEAD`** (verified in a clean worktree — pre-existing, unrelated to this work) ·
`npm run build` green · `check:loc` green (`gmail-poll.ts` ratcheted 1468 → 1466).

## Reproducing

```bash
# 0. build the audit scripts
./node_modules/.bin/esbuild scripts/audit/<name>.mts --bundle --platform=node --format=esm \
  --target=node20 --packages=external --alias:@=./src \
  --alias:server-only=./node_modules/next/dist/compiled/server-only/empty.js \
  --outfile=.audit-build/<name>.mjs

# 1. replay the archived corpus (no mailbox credentials needed)
DOTENV_CONFIG_PATH=.env.local GMAIL_ORG_ID=org_default node .audit-build/fetch-archived-evidence.mjs \
  --since=2026-04-01 --out=.audit-build/archived-2026-08-17.json

# 2. blind-spot census, then cross-foot every extraction against its own document
node .audit-build/find-unparsed-payers.mjs --emails=… --out=…/census.md
node .audit-build/crossfoot-archived.mjs   --emails=… --out=…/crossfoot.md --json=…/crossfoot.json

# 3. reconcile everything at once, then build the booking claims (stricter: verbatim row required)
node .audit-build/reconcile-all-evidence.mjs  --emails=… --out=…/reconcile.md --claims=…/recon-claims.json
node .audit-build/collect-archived-claims.mjs --emails=… --out=…/doc-claims.json

# 4. DRY RUN the booking (omit --execute), then the owner workbook
node .audit-build/book-confirmed-payments.mjs --emails=… --claims=…/doc-claims.json --out=…/dryrun.json
node .audit-build/export-review-workbook.mjs  --dryrun=…/dryrun.json --emails=… --out=~/Downloads/Billing-Review-2026-08-17.xlsx
```

Every evidence file lands in `.audit-build/` (gitignored). Defects are logged as
**D-2026-0817-1…6** in `docs/DEFECT_LOG.md`, with the new class **C-48**.
