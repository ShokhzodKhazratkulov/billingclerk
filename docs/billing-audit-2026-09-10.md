# Billing audit — Haulspan × bank × the full mailbox (2026-09-10)

**Scope**: every open receivable (182 invoices, **$102,673.10** — BILL, not COD, not cancelled, the
two `TEST — DELETE` loads excluded) and every invoice booked Paid with a payment date in the bank
window (853), for JKX Logistics LLC (`org_default`), cross-checked per payer family.
**Sources, all read-only**:
- **Bank** — BofA …4811, 2026-04-01 → 2026-09-09: the April–July statement PDFs (each foots to its
  printed "Total deposits and other credits") plus the online-banking CSV for Aug 3 → Sep 9 (foots
  to its "Total credits", and its running balance re-derives row by row). 473 credits, $633,232.34.
- **Email** — the jkxlogistics@gmail.com mailbox, every message since 2026-03-01 (17,041), fetched
  read-only (IMAP `EXAMINE` + `BODY.PEEK`, no flag changed) and replayed through production's own
  intake pipeline; plus production's R2 archive (1,362 `.eml`).
- **Haulspan** — a RepeatableRead snapshot of loads, invoices, the payment ledger, customers, payer
  aliases and payment evidence, taken 2026-09-10 13:56 UTC.

**Nothing has been booked.** The owner workbook is `~/Downloads/Billing-Audit-2026-09-10.xlsx`.

---

## Headline

| Where the $102,673.10 of open receivables stands | Invoices | Amount |
|---|---|---|
| **Already paid — book by script** (payer document + production matcher, independently verified) | 112 | **$64,522.35** |
| Already paid — confirmed, mark in the app (bank-only, split order, or a number to correct) | 13 | $7,095.00 |
| Paid a different amount / cash with no naming document — your decision | 5 | $2,925.00 |
| Nothing in any channel says paid | 52 | $28,130.75 |

Of the 52 still open, the review of each one found most are simply **not due yet** — CarsArrive
pays ~22 days after delivery on "ACH 21" terms, and Syngin/Cox batches weekly — and the rest are
small brokers (CSF, ShipYourCarNow, Princeton, Fine Line, Direct Connect, …) whose chase history is
in sheet 4.

**The biggest single finding is operational: the Gmail connection is dead.** `jkxlogistics@gmail.com`
went `ReauthRequired` (`oauth_invalid_grant`) at **2026-08-27 21:19 UTC**. For 14 days Haulspan has
read no email: 30 machine-readable remittances (55 payment lines, $33,280) arrived and were never
processed, and nothing alarmed. **Reconnect it: haulspan.app → Email → Reconnect Gmail.**

---

## What each channel proved, per payer family

Cash landed in the bank window vs what Haulspan booked Paid in the same window. "Joined" = bank
credits that a payer remittance (or the ACH addenda) ties to named loads.

| Payer family | Credits | Cash landed | Joined | Booked paid | Open (invoices) | Open but paid |
|---|---|---|---|---|---|---|
| Syngin Technology | 51 | $204,860.00 | 50/51 | $167,685.00 | $37,925.00 (63) | $32,600.00 |
| Ready Logistics (Cox/Manheim) | 95 | $162,746.01 | 95/95 | $137,844.12 | $19,644.00 (35) | $18,694.00 |
| CarsArrive (via OPENLANE) | 45 | $28,169.00 | 43/45 | $18,359.00 | $8,295.00 (19) | $3,275.00 |
| ACV | 35 | $24,934.00 | 32/35 | $19,291.00 | $9,893.00 (20) | $7,003.00 |
| RPM Freight (TriumphPay) | 17 | $17,728.40 | via review | $16,741.40 | $940.00 (2) | — |
| Acertus (Metrogistics) | 26 | $11,813.55 | 25/26 | $10,593.20 | $4,006.10 (7) | $1,120.35 |
| PAL / Preowned | 2 | $6,837.00 | 2/2 | $4,687.00 | $2,150.00 (3) | $2,150.00 |
| 30+ smaller brokers | — | — | — | — | sheet 9 | — |

Every Syngin, Cox, CarsArrive, ACV, Acertus and PAL credit but a handful is now explained by a
payer document naming its loads — Cox by the paper-document number printed in the ACH (`ID:630…`),
ACV by the voucher reference in the addenda (`NTE*ZZZ*…`), the others by an exact total one business
day later. The "cash − booked" gap per family is the open-but-paid column plus timing at the window
edges, not missing money.

Money that is **not** broker ACH is kept apart (sheet 10): 68 mobile cheque deposits ($48,700.50),
transfers from other accounts ($32,900), a Ritchie Bros auction payout ($22,435), Zelle ($15,921.76)
and card refunds. A cheque or Zelle is attributed only where a payer's own document names the load
and the amount (e.g. JS Transport's cleared-cheque image, Fisher's "Mobile Deposit Images") — never
by amount alone.

---

## The reverse check — is every Paid invoice backed by cash?

Of the 853 invoices booked Paid with a payment date between Apr 1 and Sep 9, **726 ($358,613.21)
are cash-verified**: a bank credit or a remittance joined to one names the load for the booked
amount. The rest are listed in sheet 5:

- **25 invoices where the payer paid a different amount than Haulspan's rate** — mostly Cox paying
  **base + fuel surcharge** ($30–$100 more on 15 April–May loads, +$763.50) and four April Syngin
  loads paid $25–$100 above the rate (+$200): Haulspan revenue is understated by those amounts. The reverse
  cases are real short-pays booked as full: Cox 10592755669 ($599.50 booked, $550 paid), AHX 122833
  ($700 booked, $665 paid after AHX's fee), CSF 113684 + 114812 ($1,013.75 for $1,025.00).
- **25 invoices booked Paid with no cash found** in either channel — cheque and small payers (Rite
  Way, ShipYourCarNow, Fine Line, Faulkner, Nationwide, …) where only same-amount cheque deposits
  exist, and two JKX self-billed jobs. Not proof of non-payment: cheques carry no reference. SYNC
  13139645 stands out — booked Paid on its pickup date with no receipt at all.
- **Two duplicate-looking records** (Syngin 386523 / 00386523, where Syngin actually paid a second van
  10386522 that has no Haulspan record) — sheet 7.

## Payments for work Haulspan has no load for

**14 payer lines, $5,089** (sheet 6), every one verified by two reviewers against the payer's own
document:

| What was paid | Lines | Amount |
|---|---|---|
| Cox/Ready loads with no Haulspan row (10551711111, 10554326030, 10578173922, 10592379569, 10597775218, 10622030424, 10643890135) | 7 | $2,604.00 |
| Cox dry-run fees (JKX's own "Dry Run Request" threads) — no invoice exists | 3 | $625.00 |
| Syngin 10342780 and 10348067 (March–April) | 2 | $1,000.00 |
| CarsArrive 22197171 and 22542489 | 2 | $860.00 |

This is revenue received with no load behind it — no driver settlement line, no report line. Other
Cox-paid numbers the first pass thought missing turned out to be blank-numbered or mistyped rows
(sheet 7), and are not counted here.

## Data that blocks matching (sheet 7)

Load numbers typed with a missing or wrong digit (1063302449 for Cox 10633024449, 1063453552,
10627738236 …), ACV loads stored under a number other than ACV's Bill #, a Syngin order truncated to
`0040214`, 16 blank load numbers, uShip loads stored as composite numbers (`260604151328HIKK (#1-#2)`),
a Syngin-customer row carrying the Cox number 10588047136 (its route, driver and date are Syngin's
00366122, which has no row; the real Cox 10588047136 is a blank-numbered Ready row — two numbers to
swap, one ruling needed), and the duplicate Customer records already on the list
(ACV ×4, CarsArrive ×2, PAL ×3, Acertus ×2, Freight Tec ×2, RPM ×2, Usko ×2, uShip ×2, …).

## COD

**37 COD loads delivered since 2026-07-02 ($25,890) are still Pending** — no COD collection has been
recorded since July. Sheet 8 lists each with any same-amount cheque or Zelle within 21 days of
delivery (candidates only; confirm with the driver or the cheque image).

---

## Why payments were invisible — and what was fixed

### 1. The mailbox was disconnected and nothing said so (new class C-88)

Measured on the production row: `ReauthRequired` since 08-27, push watch lapsed 09-02. The watch's
capability check covered OpenRouter only — the IMAP credential check was retired with IMAP and
nothing replaced it — and the one volume detector that could have seen the silence ships disabled.
**Fixed**: a `capability.gmail` pipeline alarm fires for any non-revoked mailbox that is
`ReauthRequired`/`Error` or whose push watch lapsed, and resolves when it is healthy again. The card
names the mailbox and the last sync and says "Reconnect Gmail" — even before any AI judgment exists.

### 2. Five payer formats nobody could read (C-16)

The first census over the whole mailbox (not just what intake archived) found 55 payment emails from
11 senders producing nothing. Fixed with an adapter and a REAL captured document each:

| Format | Emails | What it unlocked |
|---|---|---|
| ACERTUS/Metrogistics NetSuite voucher | 27 | 35 payment rows; every Metrogistics credit now joins |
| Carpool "New payment issued" | 5 | load + VIN + amount per row |
| AHX "Scheduled Payment Notification" | 2 | the PAID total after AHX's fee, never the subtotal |
| Relay "Payment Received" (uShip) — all three notice kinds | 9 | one draft per invoice, per-vehicle rows summed |
| ePayManager "Remittance Details" CSV (Crestline, Freight Tec) | 5 | read by header name; lands as a human card (the CSV names no payer) |

Usko's statements and the ATC remittance are scanned images — OCR territory, unchanged.

### 3. The least specific parser read load offers and paperwork as payments (C-16 on a guard)

`free-text` turned ACERTUS load **offers** ("currently posted at $575 … on load 16671327", "paying
$450 on order 17541017"), a CRC **rate confirmation** ("TOTAL PAY $900.00 PAYMENT TERMS ACH") and a
Manheim **sale invoice** into payment claims — each naming a real order at its exact rate, so an
accepted load would have been proposed Paid before pickup. **Fixed**: a claim line must assert that
money moved; offer, rate-con, invoice-to-us, promise and signature wording vetoes it; and two new
headline classes (`load-offer`, `shipping-documents`) keep those emails away from the LLM fallback
too. Replayed on all 17,041 messages: 15 false claims gone, no real payment line lost.

### 4. Caught before merge by the review panel

A four-lens panel and a re-verify pass on the frozen commits found, and this PR fixes: ACERTUS
paying two units of one order would have become a false $291 short-pay (intake de-dupes identical
rows — the adapter now sums per order); Relay's single-vehicle rows and completion notices were
dropped, and its payer label swallowed the subject line; the Gmail card only named the mailbox after
an AI judgment; the audit reconciler counted a non-footing multi-load ACH as cash and let a one-digit
typo attach a payment to a neighbour's load; the booking script reused the 2026-08-03 run's
requestId for every later run and had no guard for invoices already carrying a receipt. All logged
as D-2026-0910-10 … -21.

### 5. Found by the independent Opus review

Two `opus` adversarial reviewers, each replaying all 17,041 messages through the old and the new
code side by side. The first: nothing books wrong money, and none of the 33 documents the new rules
stop reading is a payment. The second checked the fixes and blocked two of them, which were then
reverted (below). Fixed in this PR (D-2026-0910-22 … -28):

- **Amounts over $999 printed without a comma were cut short.** AHX "Total: $1475" read as $147.00;
  the older readers either did the same or skipped the row. Payers do print that shape (Relay:
  "Total amount $1400.00"). All seven readers now share one amount pattern that reads the whole
  number or refuses it.
- **The booking script trusted a snapshot.** Its "already paid" check read the book as it stood before
  the run. A payment approved in the app while the run was going (likely right after Gmail is
  reconnected) would have received a second full receipt. Each booking now re-checks the locked,
  live invoice and is **refused** if anything changed; refusals are listed separately.
- **The plain-text reader was reading our own paperwork as payments** — live in production today:
  a vendor's bill to us ("Payment due upon delivery", $132.96), and our own bank statement PDF, which
  it read as a $3,880.14 payment on load 107059 (the statement's beginning balance). Both, plus the
  dispatch wording on rate cons and offers, are now vetoed, and an id is read whole ("99955F4" is
  not 99955).
- A support footer ("Need help?") no longer stops that reader from reading a real payment notice.
- **Two widenings were tried and reverted on measurement:** reading "LOAD ID …" / "Order ID: …"
  style ids would have picked up one scanned cheque and nineteen false claims (our own receipts,
  PennDOT paperwork, load offers); narrowing the "paying" offer word re-admitted a real transport
  order. A cheque stub stays with the AI fallback.
- The fixture tooling left a cheque's bank routing and account number in a "redacted" document;
  it now zeroes them (grouped or not), and the corpus check flags any that survive.

---

## Language discipline

"No evidence found" is **not** "not paid". The bank window ends 2026-09-09, so anything paid on
Sep 10 is invisible to it; cheques, Zelle and portal payments often carry no reference; scanned
remittances were not OCR'd; and the mailbox sweep ends 2026-09-10 ~14:00 UTC.

## Deviation from the skill, recorded

The billing-audit skill reads email only through the organization's Gmail OAuth grant. That grant
was dead, and this machine does not hold the production token key, so the owner supplied an app
password for one read-only sweep: clipboard → a 0600 temp file → deleted after the sweep; never in
chat, never committed. The raw corpus stays in gitignored `.audit-build/0910/`.

## Booked — 2026-09-10

At the owner's instruction ("book all 100% accurate ones"), after one more independent check:
every one of the 112 was re-verified by two `opus` reviewers against its source email, its bank
credit and the TMS state (document lens + cash lens). Both had to confirm it, plus a mechanical
check that the printed row is in the email with this load and amount.

| | Invoices | Amount |
|---|---|---|
| **Booked** — payer document + bank cash + both reviewers | **101** | **$58,397.35** |
| Held — paid on paper (remittances dated Sep 9–10) but the deposit is not in the bank data yet | 11 | $6,125.00 |

- Booked 18:07 UTC with `--audit-id=2026-09-10`: 101 booked, 0 refused, 0 failed. Read back from
  the live database: all 101 Paid at the booked amount, exactly one active receipt each (this
  audit's requestId), and one AuditLog note each naming the payer's email (sender, subject, date,
  message id), the attachment, the verbatim printed row and the parser.
- Held until the deposit shows: Syngin VENDPYMT192516 ($2,400: 00412069, 00407397, 00412079,
  00412070), ACV 00024737/782 ($3,425: 16295582, 16244432, 16309757, 16247819, 16309749, 16244435),
  Cox 63047589 ($300: 10651007346). Re-run the booking once a statement covering Sep 10+ is in.
- Syngin 00401878: its audit note originally cited the remittance's header; it was corrected to the
  verified detail row (`08/17/2026 10401878 3C6TRVCG3LE1 14604 $600.00 $600.00 $600.00`) before
  booking.
- Data fixes the reviewers noted (no effect on the money): CarsArrive 22545757 VIN `AXO01356` has a
  letter O for a zero (`AX001356`); duplicate customer records "CarsArrive Network" and "Preowned";
  delivery dates later than the payer's invoice or payment on 10651063980, 10652522215, 00405923,
  00403902, 00408914, 00401880.
- The booking notes record `after.paidDate` as `{}` — an app-wide audit defect found here
  (D-2026-0910-40, fixed in this PR); the paid date itself is correct on each invoice and receipt.

## Booking — owner action

1. Reconnect Gmail (above).
2. Sheet 1 is **done** for 101 invoices (see "Booked — 2026-09-10"). Do **not** re-run the original
   full booking command against `final/doc-claims.json`: it would book the 11 held invoices on the
   remittance alone. Once a bank statement covering Sep 10 onward shows their deposits (Syngin
   $2,400; ACV $3,425, addenda `NTE*ZZZ*00024737/782`; MANHEIM `ID:63047589` $300), build an approved
   claims file for just those rows (`.audit-build/0910/book0910/make-approved.cjs`), dry-run it, then
   `--execute` with that day's `--audit-id`. Every booking re-checks the locked live invoice.
3. Sheet 2: mark the 13 confirmed invoices in the app (amount, date and reference given per row).
4. Sheet 3: the five money decisions and the policy questions (Acertus net-of-3% storage, Cox fuel
   surcharge, COD collection, unclassified cash).

## Reproducing

```bash
# bank
node .audit-build/parse-bank-statement.mjs --pdf="…/eStmt_2026-07-31 (1).pdf" --out=bank-2026-07.json
node .audit-build/parse-bank-csv.mjs --csv="…/stmt (1).csv" --dedupe-against=bank-2026-07.json --out=bank-csv.json
# email: the archive (no credentials) and, when available, a read-only mailbox replay
DOTENV_CONFIG_PATH=.env.local node .audit-build/fetch-archived-evidence.mjs --since=2026-04-01 --out=archived.json
node .audit-build/crossfoot-archived.mjs --emails=<sweep> [--raw-dir=<eml dir>] --json=crossfoot.json --out=crossfoot.md
# three ways, per payer family
node .audit-build/three-way-audit.mjs --book=book.json --bank=bank-all.json --emails=archived.json,imap.json \
  --crossfoot=crossfoot.json,crossfoot-imap.json --corpus=corpus --imap-dir=imap --out=out/
# claims + dry run
node .audit-build/collect-archived-claims.mjs --emails=<sweep> [--raw-dir=<eml dir>] --out=doc-claims.json
node .audit-build/book-confirmed-payments.mjs --emails=<sweep> --claims=doc-claims.json --out=dryrun.json
```

Gates on the branch: `tsc` clean · `vitest` 1,211 files / 10,814 tests green including every
PostgreSQL test against a PG18 gate database with a NOBYPASSRLS app role, plus the ACC-1 cutover gate
(which now proves the guarded booking refusal) · `eslint` 0 errors · `check:loc` · `next build`.
Final full-mailbox replay, old vs final adapters, all 17,041 messages: 3 drafts changed, all removed,
all false claims (a vendor's bill to us ×2, our own bank statement's $3,880.14); none gained. The
audit's own pipeline re-run on the final code reproduces the dry run, claims and three-way tables
byte for byte (112 invoices, $64,522.35).
