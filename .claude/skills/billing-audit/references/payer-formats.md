# Broker payment formats — what each one sends, and what bit us

Every entry was measured against real mail in the JKX mailbox (2026-08-03 audit). Amounts and
counts are from that run. **Check this file before writing a new adapter** — the format may
already be known, and the traps repeat across payers.

---

## Syngin Technology — `system@sent-via.netsuite.com`

- **Subject** `Payment Notification From Syngin Technology LLC`
- **Body** EMPTY. Everything is in `VENDPYMT<n>.pdf`.
- **Shape** header block with ONE `VENDPYMT<n>` token, then a `Transaction Detail` table:
  `07/28/2026 10397324 1FDUF4GY7BEA 38135 $1,200.00 $1,200.00 $1,200.00`
  Columns are ORIGINAL / AMOUNT DUE / DISCOUNT / PAYMENT — **DISCOUNT is often blank**, so take
  the LAST money token, never a fixed column index.
- **Total** `TOTAL $6,600.00` → stamp as `statedTotalCents`.
- **Refs** Syngin prints `10` + its order id; we store the same order **zero-padded**.
  `10397324` and `00397324` must collapse to `397324` (both rules live in `normalizeRef`).
- **Traps hit** ESP List-Unsubscribe kill (96/96 dropped) · batch-total collapse · key mismatch ·
  payer alias `SYNGIN` vs customer `Syngin Technology`.
- Adapter `syngin-vendpymt`.

## Cox / Manheim / Ready Logistics — `Manheim_Financials_WF@coxautoinc.com`

- **Subject** `Separate Remittance Advice: paper document number - <n>`
- **Body** carries everything; **no attachment**.
- **Shape** label/value block then a detail table:
  `10631010287 | Jul 31, 2026 | 500.00 | USD | .00 | 500.00 | <VIN>:From <city>`
  "Amount Withheld" prints as a bare `.00`; the DISCOUNT column may be absent.
- **Join key** Cox's **invoice number** IS our load number. The VIN is a second signal.
- **Dates** `Jul 31, 2026` — month-name form, which `parseDateAtBoundary` does not take.
  Convert with a month table, never `new Date(str)` (locale/timezone drift).
- **Total** `Payment Amount 1,240.00`.
- **Trap hit** no adapter knew the body shape → free-text claimed it and read the **VIN as the
  ref** and the batch total as the amount. 286 lines matched nothing.
- Adapter `cox-remittance-advice`. (Distinct from `cox-csv`, which handles a CSV attachment.)

## PAL / Preowned Auto Logistics — `accounting@palmoves.com`

- **Subject** `Preowned Auto Logistics - JKX LOGISTICS LLC` — **no payment word at all**.
- **Attachment** `Remittance Advice for <carrier>.pdf` ← the payment intent is in the FILENAME.
- **Shape** `Invoice 712911 July 2, 2026 800.00 0.00 800.00` — amounts **bare**, columns
  Amount Due / Discount Taken / Amount Paid → take the LAST.
- **Total** `Deposit Amount: 4,687.00`, plus `Remittance Advice Number: ACH20257805`.
- **Watch** PAL sometimes bills several of our loads on ONE combined invoice (699336 = our
  699328 + 699329, $525 each). The collector correctly refuses to split; a human confirms.
- **Trap hit** neutral subject + non-allowlisted sender → never extracted.
- Adapter `pal-remittance-advice`.

## ACV Auctions — `payments@acvauctions.com`

- **Subject** `Payment Notification <ref>/<n>`
- **Body** an HTML table that flattens to ONE run.
- **Shape** `Bill #15943983-T <orderId> <VIN> <Make> <Model> $265.00 $265.00` — last `$` is
  Payment Amt. `-T` suffix strips in `normalizeRef`.
- **Header ref** `Reference Number 00023942/269` — the payer's id, **never the match key**
  (this is the documented wrong-field trap; it cost three prod misses).
- **Trap hit** line-based loop + flattened table → first bill only, paired with the batch total.
- Adapter `acv-voucher` (segments on the `Bill #` token, works flat or newline-separated).

## CarsArrive — `carsarrivepayments@carsarrive.com`

- **Subject** `CARSARRIVE payment-<carrier>`
- **Shape** `22386979 5TDKK3DC4CS243126 2012 Toyota Sienna 290.00 2000785882`
  = load · VIN · vehicle · **BARE amount** · confirmation #.
- **Total** `issued payment in the amount of $624.00` / `Grand Total $624.00`.
- **Trap hit** row amounts have **no `$`**, so every `$`-anchored adapter skipped them. 159
  emails collected and tier-1 admitted, all yielding zero — blindness that looked like silence.
- Adapter `carsarrive-payment`. Confirmation # is audit metadata only.

## SuperPay (Super Dispatch) — `paperless@superdispatch.com`

- **Subject** `$500.00 SuperPay from <Broker>` — amount + rails in the subject.
- **Body** ONE sentence: `You received $500.00 from MBA Logistics LLC for delivering Load ID: 51735`
  — amount, payer and OUR load id together. The cleanest evidence any payer sends.
- **payerLabel must be the BROKER**, not Super Dispatch, which is only the rails.
- **Bank side** lands as `… CO ID:SUPERD CCD`.
- **Traps hit** List-Unsubscribe + no attachment (missed the attachment-based exemption) ·
  **raw HTML inside a text/plain part** so adapters saw 44KB of markup.
- Adapter `superpay-notice`. `extractBlobs` now converts a markup body.

## ACERTUS — `billing@acertusdelivers.com`

- **Subject** `<orderId> - ACERTUS Peace of Mind Payment Confirmation`; **body empty**.
- Amount is **NULL by design** — the mail confirms a payment happened, not how much, so it can
  never reach `exact` and always needs a human. That is correct, not a bug.
- Requires the `Subject: ` prefix in the blob (production's `processEmail` prepends it; make
  sure any audit tool mirrors that or ACERTUS will look falsely blind).
- Adapter `acertus-confirmation`.

## Montway — `accounting@montway.com`

- Reply to our invoice: `This order has already been processed and *paid* on *05/22/26*`.
- Ref `002113-1` — **keeps its leading zeros AND dash**; `normalizeRef`'s zero-strip applies to
  purely-numeric keys only, which is what protects this. There is a standing regression test.

## Usko Logistics — `accounting@uskologistics.com`

- Sends `Carrier-statement-<n>.pdf` with subject `Remittance`.
- **The PDF is a SCAN with no text layer** → OCR territory. Still unreadable by the
  deterministic path; treat as a STRONG lead when a bank credit corroborates, not a confirmation.

## ACERTUS / Metrogistics voucher — `billing@acertusdelivers.com` (and ACERTUS coordinators)

- **Subject** `Payment Notification 0000xxxx/yyy` (same NetSuite family as ACV — but NO `Bill #`).
- **Shape** flattened: `Description Order ID Load ID Due Date Amount Due Payment Amount 16704777
  4/5/2026 $232.80 $232.80 16700951 4/5/2026 $232.80 $232.80   Amount $465.60`.
  Order ID = our load number. Payment = the SECOND amount. `DRYRUN <date> $x $x` = a dry-run fee,
  names no load. Two identical rows = two units of one order (17402165 ×2, $582) — never dedupe.
- **Bank** `METROGISTICS DES:PAYMENT ID:3136822` (constant vendor id) — join by amount + date.
- **Money basis** Haulspan stores ACERTUS loads NET of a 3% fee ($921.50 = $950 × 0.97); the
  voucher pays the net, so they match — the money-verify agent flags every one as a rate mismatch.
- Adapter `acertus-voucher` (2026-09-10). The amountless `… Peace of Mind Payment Confirmation` is
  `acertus-confirmation`.

## Carpool — `payments@carpoollogistics.com`

- **Subject** `New payment issued from Carpool Logistics`; markdown table
  `|311272|08/25/2026|1FTBF2BA3TED95405|$1,200.00` + `Payment Total:` + `Submitted Date:`.
- **Bank** `Carpool Logistic DES:MercuryACH … PMT INFO:Carpool Payment - Loads: 311272` — the ACH
  itself names the load. Adapter `carpool-remittance`.

## Auto Hauler Exchange — `accounting@autohaulerx.com`

- **Subject** `AHX Load #129668 - Scheduled Payment Notification`; `Subtotal: $500 … *Total:* $475`
  — AHX keeps a fee; the PAID amount is Total. **Trap hit:** `Total:` also matches inside
  `Subtotal:` (caught by the golden corpus). **Bank** `Transfer Auto Hauler Exchange ; "AHXM104374"`
  (the manifest id). Adapter `ahx-payment`.

## uShip via Relay — `noreply@relaypayments.com`

- **Subject** `Payment Received from uShip Logistics LLC`; rows are per VEHICLE (`<invoice> -2
  $250.00 <invoice> -1 $250.00`) under `Total amount`; one notice can name two invoices and itemise
  only one. Adapter `relay-payment` groups to ONE draft per invoice. **Bank** `RELAY PAYMENTS DES:USHP`.
- Haulspan often stores uShip loads with a composite number (`260604151328HIKK (#1-#2)`) that no
  payer ref can match — fix the load number, not the matcher.

## ePayManager (Crestline, Freight Tec) — `application@epaymanager.com`

- **Subject** `Remittance Details for <BROKER>`; CSV attachment with `Reference #` (the carrier
  invoice ref = our load number) and `Customer Reference #` (often the VIN). **Bank**
  `CRESTLINE DES:EPAYMGR ID:CL60555` / `FREIGHT TEC DES:A ID:1062849`. Adapter `epaymanager-csv`.

## Bank originators that are RAILS, not payers (2026-09-10)

- `OPENLANE INC.` = CarsArrive's payments — measured: 43 of 45 OPENLANE credits (Apr–Sep) equal a
  `CARSARRIVE payment` email's total, dated the next business day.
- `MANHEIM US DES:EDI PYMNTS ID:<n>` = Ready Logistics; `<n>` IS the Cox paper document number.
- `… CO ID:SUPERD` = Super Dispatch SuperPay; the originator name is the broker, `DES:` is often our load.
- `… DES:TriumphPay` = RPM / Roadana / Direct Connect (fees may be netted).
- `RELAY PAYMENTS DES:USHP` = uShip. `V2 LOGISTICS COR DES:RapidPay … PMT INFO:R24…` = RoadRunner, PMT INFO = our load.
- `BKOFAMERICA MOBILE … DEPOSIT` = a cheque, `Zelle payment from …` = Zelle, `Online/Mobile transfer from CHK …` = internal — none is broker ACH.

## Bank statement (Bank of America business) — the second channel

- Parse only `Deposits and other credits`. **Cross-foot to the statement's own total** and
  refuse to emit a short ledger.
- ACH addenda often names our load: `DES:51735`, `ID:CL64801`, `REF*IV*<n>`, and free text such
  as `PMT INFO:Payment JCT53277 from JCT`. **Search the WHOLE description**, not a truncation —
  a truncated string once produced a false "no match" during this audit.
- Record `page` and the verbatim row; a booking should cite statement + page.
- Batch payers (Syngin, Cox) send one ACH per week with no per-load ref → subset-sum, and only
  a UNIQUE solution counts.
- Mobile cheque deposits carry no reference at all — permanently unattributable from the
  statement alone.

---

## Data-quality issues that block matching (fix in the TMS, not in code)

- **Duplicate Customer records** — PAL / Preowned / Preowned Auto Logistics, Inc.;
  ACV Transportation / ACV Transportation LLC. `expandPayerFamilies` deliberately refuses to
  alias when a family has 2+ live records, so these payers can **never** auto-book until merged.
  This is the highest-value cleanup available.
- **Duplicate loads** — `386523` / `00386523` are the same Syngin order (same VIN, same $800),
  both booked Paid: $800 counted twice.
- **Missing loads** — ACV paid $550 for bill `15862504`, which does not exist in the database.
