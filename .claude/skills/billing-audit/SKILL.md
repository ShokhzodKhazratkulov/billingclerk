---
name: billing-audit
description: Reconcile broker payments against the invoice book — find invoices that were already paid but are still being chased, book them with evidence, and fix whatever made the payment invisible. Use when asked to audit billing/AR, check for missed or unbooked payments, reconcile a bank statement or remittance emails against the TMS, investigate why a payer's payments are not matching, or when a payment "should have been captured but wasn't".
---

# Billing audit

Reconcile every channel that can prove a payment against the whole open invoice book.

## The one rule that matters

**Work evidence-first, never payer-by-payer.**

The 2026-08-03 audit found $32,625 across 61 invoices — but it found them in five painful
rounds, because each round chased whichever payer had just been noticed. Coverage tracked *what
had been investigated*, not *what the evidence said*. The owner caught three separate misses
that way (bank-confirmed loads never booked, SuperPay, CarsArrive).

So: **run the blind-spot census FIRST**, before writing a single parser. It answers "which
payment formats can nothing read?" directly.

```bash
node .audit-build/find-unparsed.mjs --emails=<sweep.json> --out=<census.md>
```

Then fix formats in order of the balance still open with that payer.

## Order of work

0. **Check the mailbox connection FIRST** — read `GmailConnection.status` / `lastSyncAt` for the
   org. On 2026-09-10 it had been `ReauthRequired` for 14 days while the owner believed email was
   connected; every channel downstream of it was silent (DEFECT_LOG C-88).
1. **Replay the archived Gmail API corpus** (read-only) → `fetch-archived-evidence.mts`
2. **Census the blind formats** → `find-unparsed-payers.mts` ← *do not skip* — and run it over
   the FULL mailbox when you can: the archive holds only what intake chose to keep (it had 2 of 27
   ACERTUS vouchers on 2026-09-10)
3. **Parse the bank** → `parse-bank-statement.mts` per statement PDF, `parse-bank-csv.mts` for an
   online-banking CSV export (covers the weeks no statement exists for yet; foots to its own
   "Total credits", re-derives the running balance, drops boundary-day credits already on the
   prior statement with `--dedupe-against=`). Both refuse to emit a short ledger.
4. **Reconcile three ways, per payer family** → `three-way-audit.mts` (book × bank × every
   remittance; joins each remittance to the bank credit it rides on; reverse-checks Paid invoices;
   families in `payer-families.ts`). `reconcile-all-evidence.mts` remains for a quick bank+email pass.
5. **Fix each unreadable format** — adapter + golden fixture + tests. A format a census lists is
   fixed in the same audit, never "still open" (the 2026-08-17 census listed ACERTUS; it stayed
   unread for three more weeks)
6. **Book what is CONFIRMED** → `book-confirmed-payments.mts` (dry run first, always)
7. **Export the owner workbook** → `export-billing-workbook.mts`

Scripts live in `scripts/audit/`, build with esbuild into `.audit-build/` (gitignored):

```bash
./node_modules/.bin/esbuild scripts/audit/<name>.mts --bundle --platform=node --format=esm \
  --target=node20 --packages=external --alias:@=./src \
  --alias:server-only=./node_modules/next/dist/compiled/server-only/empty.js \
  --outfile=.audit-build/<name>.mjs
DOTENV_CONFIG_PATH=.env.local node .audit-build/<name>.mjs …
```

Neon and object storage may require unsandboxed network access.

## The booking bar — never lower it

Book an invoice only when **a channel NAMES the load AND the amount EQUALS the invoice gross**.

- Two independent sources agreeing (production matcher + the payer's document) is the standard.
- One source is acceptable *only* when the other is structurally blocked (e.g. duplicate
  Customer records make the payer signal unresolvable) — and say so in the audit row.
- Amount ≠ gross is a short/over-pay: **never auto-book**, hand it to a human.
- A subset-sum that has more than one solution is not evidence. Report the count, book nothing.

Always `--dry-run` first (omit `--execute`). The script is idempotent; re-running is safe.

## Provenance is not optional

Every booking must record, in the same transaction as the money:

`messageId` · `from` · `subject` · `sentAt` · `attachment` · **the verbatim source row** ·
`parsedBy` — or for a bank-channel booking: statement filename, **page**, and the ACH line.

Written via `logAction` into `AuditLog.changes.verifiedAgainst`. A bare reference string that
nobody can trace back is not an audit trail. Older incomplete rows are reported for review;
the retired mailbox backfill script no longer exists.

## Never hand-write the money UPDATE

Use `markPaidTx` (`src/lib/financials/mark-paid.ts`) inside `withOrg`. It enforces the
contracts the web PUT enforces: measured amount required, COD billed-unpaid refused, `paidDate`
append-once, `paymentReference` fill-only-if-empty, driver split untouched.

## Language discipline

**"No evidence found" is NOT "not paid".** Say which channels were checked and which were
unavailable. Known coverage holes: a bank statement covers only its own month; some brokers
send no payment email at all; cheque/mobile deposits carry no reference; scanned PDFs need OCR
this audit does not run.

## Payer formats and their traps

See `references/payer-formats.md` for the full catalogue. The recurring shapes:

| Trap | Where it bit |
|---|---|
| Multi-row table collapsed to ONE row carrying the **batch total** | Syngin, Cox, ACV — would have booked a $1,200 invoice as paid $6,600 |
| Row amounts are **bare** (no `$`) so `$`-anchored regexes skip them | CarsArrive |
| Body is **HTML inside a text/plain part** → adapters see markup | SuperPay |
| Transactional mail carries **List-Unsubscribe** (ESP) → hard bulk kill | Syngin (NetSuite), SuperPay |
| Payment intent lives in the **attachment filename**, not the subject | PAL |
| Keys never collapse: `10`-prefix vs our zero-padded ids | Syngin — `10397324` vs `00397324` |
| One broker under **several Customer records** → payer signal can never confirm | PAL ×3, ACV ×2 |
| Subject-anchored adapters need `Subject:` prepended to the blob | ACERTUS |

## Defect class C-16

*A parser or gate built against an IMAGINED format, with nothing measuring the real one.*

Unit tests written from the same imagined shape agree with the code and both are wrong. The
failure is silent — a parse yields nothing, or something plausible. **An adapter may not ship on
a synthetic fixture alone**: every payer path needs a REAL captured document in the golden
corpus, and any document with a printed total must cross-foot.

Detection signals, worth alerting on: a known payer producing **zero evidence for a whole
window**, or a high unmatched-line rate. Silence is not success.

## Before finishing

- `tsc` clean · full `vitest` · `npm run build` (needs unsandboxed — Turbopack binds a port)
- New real fixture in `src/lib/recon-agent/golden/fixtures/` + manifest row, **before** the fix
- Append the defect to `docs/DEFECT_LOG.md` with a "why didn't our process catch this?" line
- Re-verify against the live DB: booked count, £0 inconsistent rows, audit rows written
- `npm run lint` must be clean

## Where the inputs live (this machine)

- **Bank statements: `~/Downloads/Billing Audit/Bank Statements/`** — the owner's BofA `eStmt_*.pdf`
  downloads for the business checking that receives broker ACH (account ending 4811). As of
  2026-08-18: April, May, June, July 2026, all four footing exactly to their own printed
  "Total deposits and other credits" ($100,112.67 / $132,429.86 / $106,315.95 / $139,434.67 =
  **358 credits, $478,293.15**). A month's statement only exists after its cycle closes, so the
  freshest deliveries always lack bank coverage until the following month.
- **Email evidence:** the only live transport is the organization-owned Gmail OAuth API
  (`users.watch` → Pub/Sub → `history.list` → `messages.get(format=raw)`). Use
  `scripts/audit/fetch-archived-evidence.mts` for a read-only replay of the `.eml` documents
  connected Gmail intake archived in object storage (`Document.source = "email"`,
  `mime = "message/rfc822"`) through the same pipeline and emits the same JSON. State its coverage
  limit in the report — a message intake never archived was never stored. Measure provider-side
  coverage through the connected Gmail history/ingestion ledgers, never mailbox passwords.
  **2026-09-10 exception, owner-approved:** with the OAuth grant dead and the token-encryption key
  not on this machine, the owner supplied an app password for ONE read-only sweep (IMAP `EXAMINE` +
  `BODY.PEEK` — no flag, move or delete), handed over clipboard → temp netrc → deleted, never in
  chat. The raw corpus stays in gitignored `.audit-build/`. Ask again each time; it is not standing.
- **Bank CSV:** the same folder may hold `stmt (N).csv` — BofA's online "download transactions"
  export (2026-09-10: 07/31 → 09/10, 119 credits, $157,161.76). Its quoted descriptions contain
  unescaped quotes (Zelle memos); `parse-bank-csv.mts` reads rows right-anchored for that reason.

## Prior audits

- `docs/billing-audit-2026-09-10.md` — the three-way audit (Haulspan × bank Apr 1–Sep 9 × the full
  mailbox): Gmail intake dead 14 days (C-88), five unread payer formats fixed, free-text offer/rate-con
  false claims killed, per-family cash reconciliation and the reverse check of every Paid invoice

- `docs/billing-audit-2026-08-17.md` — the recon-agent cutover audit: $23,700 across 47 invoices
  already paid but still open, new defect class C-48, five parser/guard fixes
- `docs/billing-audit-2026-08-03.md` — the full report (headline, defects, measured effect)
- `docs/billing-audit-all-channels-2026-08-03.md` — evidence-first reconciliation
- `docs/billing-audit-blind-spot-census-2026-08-03.md` — unreadable formats by sender
- `docs/billing-audit-syngin-2026-08-03.md`, `-cox-`, booking-result JSONs
