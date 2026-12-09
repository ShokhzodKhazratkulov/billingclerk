/**
 * Golden corpus — ADAPTER cases (per-format extractor expectations). Split from ./manifest.ts
 * to stay under the LOC ceiling; see manifest.ts for the corpus-wide explanatory contract and
 * golden/README.md for the hand-verification method. Content here is byte-identical to the
 * original manifest.ts entries — only the file location changed.
 */
import { d, tag, type GoldenCase } from "./manifest-types";

/** cox-csv comma-verbatim KNOWN-ISSUE (hand-verified): the amount is CORRECT and appears in
 *  the CSV, but guard-1's left-boundary `(?<![\d.,])` rejects a candidate preceded by a comma
 *  (the CSV delimiter), so EVERY cox-csv row is stamped amountUnverified=true and can never
 *  auto-book. Locked as the CURRENT (wrong) verdict so a guard fix (allow a comma-delimiter
 *  left-context) visibly flips these three. */
const COX_UNVERIFIED_NOTE =
  "FIXED same-day (golden-corpus catch): guard-1's blanket left-comma rejection flagged every CSV-delimited amount unverified (cox-csv could never auto-book). Boundary now rejects a comma ONLY when it follows a digit (a thousands separator); a delimiter comma is legal. These three verify.";

export const ADAPTER_CASES: GoldenCase[] = [
  // ── adapter: montway-reply (REAL captured .emls) ─────────────────────────────────────────
  {
    file: "accounting-montway-com-re-your-invoice-jkx-5076-fo-9mth99.txt",
    category: "adapter:montway-reply",
    status: "locked",
    stripChanges: true,
    drafts: [d("Montway Auto Transport", "002195-1", null, "2026-05-13", tag("montway-reply"), false)],
    note: "Real Montway paid reply. Body 'processed and *paid* on *05/13/26*' → paid-date 2026-05-13; amount NULL (reply names none). Ref 002195-1 keeps leading zeros + dash.",
  },
  {
    file: "accounting-montway-com-re-your-invoice-jkx-5099-fo-0uanw7.txt",
    category: "adapter:montway-reply",
    status: "locked",
    stripChanges: true,
    drafts: [d("Montway Auto Transport", "002113-1", null, "2026-05-22", tag("montway-reply"), false)],
    note: "Real Montway paid reply. Body 'paid on *05/22/26*' → 2026-05-22; amount NULL. The audit-found pre-adapter miss the montway-reply adapter now heals.",
  },
  // ── adapter: acv-voucher, FLATTENED HTML (REAL) ──────────────────────────────────────────
  {
    file: "payments-acvauctions-com-payment-voucher-real-flat.txt",
    category: "adapter:acv-voucher",
    status: "locked",
    drafts: [
      d("Unknown Payer", "15943983-T", 26500, "2026-07-27", tag("acv-voucher"), false),
      d("Unknown Payer", "15937697-T", 29000, "2026-07-27", tag("acv-voucher"), false),
    ],
    note:
      "REAL emailed ACV voucher (audit 2026-08-03) — the BATCH-TOTAL regression lock for the flattened " +
      "shape. The HTML table converts to ONE flat run, so the old line-based loop saw a single line, " +
      "matched only the FIRST bill, and took the last $-amount in the whole document (the voucher " +
      "TOTAL). Six ACV invoices ($1,655) stayed open on that. The parse now segments on the Bill # " +
      "token, so both rows are read with their own Payment Amt and sum to the stated $555.00.",
  },
  // ── adapter: acertus-confirmation (REAL) ─────────────────────────────────────────────────
  {
    file: "billing-acertusdelivers-com-17532633-acertus-peace-l7n3lm.txt",
    category: "adapter:acertus-confirmation",
    status: "locked",
    drafts: [d("Acertus", "17532633", null, null, tag("acertus-confirmation"), false)],
    note: "Real ACERTUS 'Peace of Mind Payment Confirmation'. Subject carries the ONLY datum (order 17532633); amount NULL (body is boilerplate).",
  },
  {
    file: "billing-acertusdelivers-com-17581369-acertus-peace-qqckq3.txt",
    category: "adapter:acertus-confirmation",
    status: "locked",
    drafts: [d("Acertus", "17581369", null, null, tag("acertus-confirmation"), false)],
    note: "Real ACERTUS confirmation, order 17581369, amount NULL.",
  },
  {
    file: "billing-acertusdelivers-com-17585493-acertus-peace-4s4ek4.txt",
    category: "adapter:acertus-confirmation",
    status: "locked",
    drafts: [d("Acertus", "17585493", null, null, tag("acertus-confirmation"), false)],
    note: "Real ACERTUS confirmation, order 17585493, amount NULL.",
  },
  // ── adapter: cox-csv (REAL captured Supplier Details Letter) ─────────────────────────────
  {
    file: "manheim-financials-coxautoinc-com-supplier-details-letter-cox814.txt",
    category: "adapter:cox-csv",
    status: "locked",
    drafts: [
      d("Manheim", "10639029730", 55000, null, tag("cox-csv"), false),
      d("Manheim", "10638608317", 100000, null, tag("cox-csv"), false),
    ],
    note:
      "BILLING AUDIT 2026-08-17 — the first REAL cox-csv document (every prior fixture was built " +
      "from a roadmap format description, C-16). It broke the adapter in three ways at once. (1) Its " +
      "'Invoice Number' cell ends in a stray TAB, and the splitter treated comma AND tab as " +
      "delimiters, so rows split into 24 cells against a 23-cell header and EVERY column from 8 " +
      "onward shifted — the ref column landed on the VIN. (2) The header carries SEVEN amount-ish " +
      "columns; taking the first stamped 'Payment Amount' = $1,550.00, the whole ACH batch, onto " +
      "both a $550.00 and a $1,000.00 invoice. (3) The join key is 'Invoice Number' (which carries " +
      "OUR load number); the only column the adapter recognised as a ref, 'Work Order', is EMPTY on " +
      "every row. Fixed: one delimiter per document, per-row paid amount preferred over any batch " +
      "column, invoice-number accepted as a join key. The two rows now cross-foot to the letter's " +
      "own $1,550.00 Payment Amount. evidenceDate is null: the letter prints '14-AUG-26', which " +
      "parseDateAtBoundary does not read — display/dedupe only, never a match signal. HAND-VERIFIED.",
  },
  // ── adapter: cox-csv (SYNTHETIC format-doc) — comma-verbatim class, FIXED ────────────────
  {
    file: "synth-cox-csv-two-loads.txt",
    category: "failure-class:cox-csv-comma-verbatim",
    status: "locked",
    drafts: [
      d("Manheim", "10575115856", 30000, "2026-08-22", tag("cox-csv"), false),
      d("Manheim", "10575111367", 45050, "2026-08-22", tag("cox-csv"), false),
    ],
    note: `Cox/Manheim Supplier Details CSV, two loads. Amounts $300.00 + $450.50 HAND-VERIFIED correct. ${COX_UNVERIFIED_NOTE}`,
  },
  {
    file: "synth-cox-csv-reordered-header.txt",
    category: "adapter:cox-csv",
    status: "locked",
    drafts: [d("Manheim", "10575115856", 30000, "2026-08-22", tag("cox-csv"), false)],
    note: `Header columns reordered (map-by-name) — ref/amount/date still correct. ${COX_UNVERIFIED_NOTE}`,
  },
  {
    file: "synth-cox-csv-blank-order-id.txt",
    category: "adapter:cox-csv",
    status: "locked",
    drafts: [d("Manheim", "10575115856", 30000, null, tag("cox-csv"), false)],
    note: `Blank Order ID row is SKIPPED (unmatchable); the one real row parses. ${COX_UNVERIFIED_NOTE}`,
  },
  // ── adapter: syngin-vendpymt (SYNTHETIC format-doc) ──────────────────────────────────────
  {
    file: "synth-syngin-vendpymt-two.txt",
    category: "adapter:syngin-vendpymt",
    status: "locked",
    drafts: [
      d("Syngin", "10233145", 45000, "2026-08-19", tag("syngin-vendpymt"), false),
      d("Syngin", "10233146", 52500, "2026-08-19", tag("syngin-vendpymt"), false),
    ],
    note: "Syngin VENDPYMT table. Order id is the ref (not the VENDPYMT#). Amounts $450.00 + $525.00 HAND-VERIFIED; space-delimited + $-led so guard-1 verifies.",
  },
  {
    file: "syngin-vendpymt-remittance-real-multirow.txt",
    category: "adapter:syngin-vendpymt",
    status: "locked",
    drafts: [
      d("Syngin", "10397324", 120000, "2026-07-28", tag("syngin-vendpymt"), false),
      d("Syngin", "10396551", 60000, "2026-07-28", tag("syngin-vendpymt"), false),
      d("Syngin", "10398879", 60000, "2026-07-29", tag("syngin-vendpymt"), false),
      d("Syngin", "10397331", 60000, "2026-07-29", tag("syngin-vendpymt"), false),
      d("Syngin", "10395592", 60000, "2026-07-29", tag("syngin-vendpymt"), false),
      d("Syngin", "10398886", 60000, "2026-07-29", tag("syngin-vendpymt"), false),
      d("Syngin", "10398870", 60000, "2026-07-29", tag("syngin-vendpymt"), false),
      d("Syngin", "10396226", 60000, "2026-07-30", tag("syngin-vendpymt"), false),
      d("Syngin", "10396722", 60000, "2026-07-30", tag("syngin-vendpymt"), false),
      d("Syngin", "10397323", 30000, "2026-07-30", tag("syngin-vendpymt"), false),
      d("Syngin", "10398994", 30000, "2026-07-30", tag("syngin-vendpymt"), false),
    ],
    note:
      "REAL Syngin advice PDF text (audit 2026-08-03) — the BATCH-TOTAL defect's regression lock. " +
      "The old parser required a VENDPYMT token on each row; this document carries it ONCE in the header, " +
      "so it yielded ONE draft pairing ref 10397324 (a $1,200 load) with the header's $6,600 BATCH TOTAL — " +
      "booking it would have marked a $1,200 invoice paid $6,600 and dropped ten loads. Now 11 rows, each " +
      "with its own Amount Paid; they sum to the printed TOTAL $6,600.00, so the line-sum guard passes and " +
      "guard-1 verifies every $-led amount. HAND-VERIFIED against the voucher.",
  },
  // ── adapter: superpay-notice (REAL) ──────────────────────────────────────────────────────
  {
    file: "paperless-superdispatch-com-superpay-notice-real.txt",
    category: "adapter:superpay-notice",
    status: "locked",
    drafts: [d("Dealer Direct Transportation LLC", "44562", 55000, null, tag("superpay-notice"), false)],
    note:
      "REAL Super Dispatch SuperPay notice (audit 2026-08-03, owner-caught). One sentence carries " +
      "all three signals — amount, payer and OUR load id — yet it was invisible twice over: the " +
      "notice ships with List-Unsubscribe from a non-allowlisted sender (hard bulk kill, and it " +
      "has no attachment so the earlier ESP exemption missed it), and Super Dispatch serves raw " +
      "HTML inside a text/plain part, so the adapters saw markup. This fixture is the text the " +
      "pipeline now hands them, AFTER markup conversion. evidenceDate is null by design: the " +
      "notice states no payment date and the adapter must never invent one. payerLabel is the " +
      "BROKER, not Super Dispatch, which is only the rails.",
  },
  // ── adapter: carsarrive-payment (REAL) ───────────────────────────────────────────────────
  {
    file: "carsarrivepayments-carsarrive-com-payment-notice-real-multirow.txt",
    category: "adapter:carsarrive-payment",
    status: "locked",
    drafts: [
      d("CarsArrive", "22226609", 38500, null, tag("carsarrive-payment"), false),
      d("CarsArrive", "22240503", 52500, null, tag("carsarrive-payment"), false),
    ],
    note:
      "REAL CarsArrive PAYMENT notice (harvested 2026-08-03 to close the gap this same PR's " +
      "C-16 rule forbids: the adapter had shipped with NO fixture at all, real or synthetic). " +
      "WHY IT WAS INVISIBLE: carsarrive.com is an ALLOWLISTED payer, so all 159 of these were " +
      "collected and tier-1 admitted and every one yielded zero drafts — the row amounts carry " +
      "NO '$' (the only '$' in the document is on the header total and the Grand Total), so " +
      "every $-anchored regex skipped them. Zero-yield on a known payer is the defect signal. " +
      "MULTI-ROW deliberately: a single-row notice cannot demonstrate row boundaries, and the " +
      "adapter's claim that a row can never absorb the next one was a docstring assertion " +
      "nothing had measured. HAND-VERIFIED against the source text: row 1 load 22226609 / VIN " +
      "1FM5K8GT2FGB38004 / 385.00, row 2 load 22240503 / VIN KL4MMBS25PB086110 / 525.00; they " +
      "sum to 910.00, which equals BOTH the header 'issued payment in the amount of $910.00' " +
      "and the printed 'Grand Total $910.00', so the line-sum guard passes on two independent " +
      "witnesses. evidenceDate is null BY DESIGN — the notice states no per-load date and the " +
      "adapter must never invent one. The confirmation number (2000766086, shared by both rows) " +
      "is the PAYER's own id: it rides in rawExtract for audit and is NEVER the match key.",
  },
  // ── adapter: pal-remittance-advice (REAL) ────────────────────────────────────────────────
  {
    file: "pal-remittance-advice-real-multirow.txt",
    category: "adapter:pal-remittance-advice",
    status: "locked",
    drafts: [
      d("Preowned Auto Logistics", "712911", 80000, "2026-07-02", tag("pal-remittance-advice"), false),
      d("Preowned Auto Logistics", "711538", 50000, "2026-06-22", tag("pal-remittance-advice"), false),
      d("Preowned Auto Logistics", "711537", 50000, "2026-06-20", tag("pal-remittance-advice"), false),
      d("Preowned Auto Logistics", "709695", 51900, "2026-06-10", tag("pal-remittance-advice"), false),
      d("Preowned Auto Logistics", "707108", 58800, "2026-05-25", tag("pal-remittance-advice"), false),
      d("Preowned Auto Logistics", "705528", 73000, "2026-05-16", tag("pal-remittance-advice"), false),
      d("Preowned Auto Logistics", "699336", 105000, "2026-04-10", tag("pal-remittance-advice"), false),
    ],
    note:
      "REAL PAL/Preowned remittance advice ACH20257805 (audit 2026-08-03). Was invisible END TO END: " +
      "palmoves.com is not allowlisted and the subject carries no payment word, so the email never " +
      "reached extraction while eight invoices ($4,687, six already Overdue and in dunning) had been " +
      "paid. Admitted now because the ATTACHMENT is remittance-named. Amounts are BARE (no $) and the " +
      "columns are Amount Due / Discount / Amount Paid, so the LAST token per row is the booked figure. " +
      "Rows sum to the printed Deposit Amount $4,687.00. NOTE 699336 is PAL's own combined invoice for " +
      "our two $525 loads 699328+699329. HAND-VERIFIED against the PDF.",
  },
  // ── adapter: cox-remittance-advice (REAL) ────────────────────────────────────────────────
  {
    file: "manheim-financials-coxautoinc-com-separate-remittance-advice-real.txt",
    category: "adapter:cox-remittance-advice",
    status: "locked",
    drafts: [
      d("Manheim", "10631010287", 50000, "2026-07-31", tag("cox-remittance-advice"), false),
      d("Manheim", "10632498732", 34000, "2026-07-31", tag("cox-remittance-advice"), false),
      d("Manheim", "10632510139", 40000, "2026-07-31", tag("cox-remittance-advice"), false),
    ],
    note:
      "REAL Cox 'Payment Remittance Advice' body (audit 2026-08-03). No attachment: the detail table is IN " +
      "the body, a shape no adapter recognized, so free-text claimed it and read the VIN as the ref and the " +
      "batch total as the amount — 286 such lines matched nothing while 17 Ready Logistics invoices ($7,084) " +
      "Cox had already paid stayed open. Now one draft per invoice row keyed on Cox's invoice number (our " +
      "load number), amounts from the row's own Amount Paid, summing to the printed $1,240.00. HAND-VERIFIED.",
  },
  // ── adapter: html-voucher (SYNTHETIC format-doc) ─────────────────────────────────────────
  {
    file: "synth-html-voucher-newline-cells.txt",
    category: "adapter:html-voucher",
    status: "locked",
    drafts: [d("CarsArrive", "17071265", 20000, "2026-08-20", tag("html-voucher"), false)],
    note: "HTML voucher — newline-separated label/value cells. Order 17071265 → $200.00 HAND-VERIFIED. The roadmap 'HTML cells are newline-separated' gotcha.",
  },
  // ── adapter: acv-voucher (REAL owner-pasted text) + line-sum failure class ────────────────
  {
    file: "synth-acv-voucher-bill-line.txt",
    category: "failure-class:acv-header-ref",
    status: "locked",
    drafts: [d("Unknown Payer", "15828098-T", 44000, "2026-07-09", tag("acv-voucher"), false)],
    note: "REAL owner-pasted ACV voucher (the wrong-field header-ref class, owner-caught 3×). Ref = the BILL # 15828098-T (NOT the header Reference Number 00023657/207). Payment Amt $440.00 = stated total → verified. HAND-VERIFIED against source.",
  },
  {
    file: "synth-acv-voucher-linesum-mismatch.txt",
    category: "failure-class:line-sum-mismatch",
    status: "locked",
    drafts: [
      d("Unknown Payer", "15900001-T", 30000, "2026-07-09", tag("acv-voucher"), true),
      d("Unknown Payer", "15900002-T", 20000, "2026-07-09", tag("acv-voucher"), true),
    ],
    note: "Line amounts $300+$200=$500 but STATED total $999 (a whole-table column mis-map). Guard-2 (line-sum cross-foot) flags EVERY row amountUnverified. Intended demo of PR-3 guard 2.",
  },
  // ── billing audit 2026-09-10: formats the FULL-MAILBOX census found unread (REAL, redacted) ──
  {
    file: "billing-acertusdelivers-com-payment-voucher-real-multirow.txt",
    category: "adapter:acertus-voucher",
    status: "locked",
    drafts: [
      d("Acertus", "16704777", 23280, "2026-04-06", tag("acertus-voucher"), false),
      d("Acertus", "16700951", 23280, "2026-04-06", tag("acertus-voucher"), false),
    ],
    note: "REAL ACERTUS NetSuite voucher 00008651/421 (captured from the mailbox; production never archived it). Two rows: order 16704777 $232.80 + order 16700951 $232.80 = printed Amount $465.60 — cross-foots; the bank shows METROGISTICS $465.60 on 2026-04-06. Header Payment Date 4/6/2026 is the evidence date. The header ref 00008651/421 must NEVER be the match key. HAND-VERIFIED.",
  },
  {
    file: "billing-acertusdelivers-com-payment-voucher-real-two-units.txt",
    category: "adapter:acertus-voucher",
    status: "locked",
    drafts: [d("Acertus", "17402165", 58200, "2026-06-18", tag("acertus-voucher"), false)],
    note: "REAL ACERTUS voucher 00008958/249: ONE order paid as two identical unit rows ('17402165 6/18/2026 $291.00 $291.00' twice, Amount $582.00); the load's invoice is $582.00 and METROGISTICS deposited $582.00 on 2026-06-18. ONE draft at the summed $582.00 — two identical drafts would be collapsed by intake's ref|amount|date de-dupe and leave a false $291 short-pay (gatekeep panel catch). HAND-VERIFIED.",
  },
  {
    file: "billing-acertusdelivers-com-payment-voucher-real-dryrun.txt",
    category: "adapter:acertus-voucher",
    status: "locked",
    drafts: [],
    note: "REAL ACERTUS voucher 00008699/169 whose only row is a DRYRUN fee ($100.00, due 2/16/2026) — it names no order/load, so ZERO drafts is correct: a dry-run fee must never be matched to an invoice by amount.",
  },
  {
    file: "payments-carpoollogistics-com-remittance-advice-real.txt",
    category: "adapter:carpool-remittance",
    status: "locked",
    drafts: [d("Carpool Logistics", "311272", 120000, "2026-08-28", tag("carpool-remittance"), false)],
    note: "REAL Carpool 'New payment issued' remittance advice: load 311272 (VIN 1FTBF2BA3TED95405) $1,200.00 = Payment Total $1,200.00; Submitted Date 08/28/2026. The bank ACH 'Carpool Logistic … Loads: 311272' $1,200.00 landed 2026-08-28. HAND-VERIFIED.",
  },
  {
    file: "accounting-autohaulerx-com-scheduled-payment-real.txt",
    category: "adapter:ahx-payment",
    status: "locked",
    drafts: [d("Auto Hauler Exchange", "129668", 47500, "2026-08-19", tag("ahx-payment"), false)],
    note: "REAL AHX 'Scheduled Payment Notification': load 129668, Subtotal $500 (the rate), Total $475 (what is PAID after AHX's fee). The draft carries the paid Total — never the Subtotal. Bank: 'Transfer Auto Hauler Exchange ; AHXM104374' $475.00 on 2026-08-19 (manifest id on the notice). HAND-VERIFIED.",
  },
  {
    file: "noreply-relaypayments-com-payment-received-real-multirow.txt",
    category: "adapter:relay-payment",
    status: "locked",
    drafts: [d("uShip Logistics LLC", "260724094821HIMM", 50000, "2026-08-25", tag("relay-payment"), false)],
    note: "REAL Relay notice: uShip invoice 260724094821HIMM itemised per vehicle (-2 $250.00, -1 $250.00) → ONE draft for the invoice at $500.00 = Total amount; Payment date Aug 25, 2026. Payer is the broker Relay names (uShip), never Relay. Bank 'RELAY PAYMENTS DES:USHP' $500.00 on 2026-08-25. HAND-VERIFIED.",
  },
  {
    file: "application-epaymanager-com-remittance-details-real-csv.txt",
    category: "adapter:epaymanager-csv",
    status: "locked",
    drafts: [d("Unknown Payer", "CL60555", 87500, "2026-08-17", tag("epaymanager-csv"), false)],
    note: "REAL ePayManager 'Remittance Details for CRESTLINE AUTO TRANSPORT' CSV attachment: Reference # CL60555 (our load number), Amount Credited 875.00, Credit Date 2026-08-17 — the same token the ACH prints ('CRESTLINE DES:EPAYMGR ID:CL60555' $875.00). Read by header name. HAND-VERIFIED.",
  },
  {
    file: "accounting-montway-com-payment-processed-real.txt",
    category: "adapter:free-text",
    status: "locked",
    drafts: [d("Unknown Payer", "3376456", 40000, null, tag("free-text"), false)],
    note: "REAL Montway 'Payment processed for Order # 3376456' — the positive control for the 2026-09-10 payment-assertion rule: 'we have sent you a payment of $400 for Order #3376456' asserts money moved, so it still parses (bank MONTWAY $400.00 on 2026-08-05). HAND-VERIFIED.",
  },
  {
    file: "miracle-auto-copy-of-check-real-attachment.txt",
    category: "adapter:free-text",
    status: "locked",
    drafts: [],
    note: "REAL scanned cheque copy (Miracle Kutztown cheque #8663, 04/07/26, $450.00, 'LOAD ID 11312483'; a COD load marked 'check deposited'). ZERO deterministic drafts is deliberate: reading label-word ids ('LOAD ID', 'Invoice number', 'Order ID:') was tried and measured on the full mailbox (billing audit 2026-09-10) — it admitted this cheque and nineteen false claims (our own receipts, PennDOT paperwork, load-assignment e-signatures, load offers), so it was reverted and a cheque stub goes to the LLM fallback. Also the redaction lock for a cheque: the MICR line (routing + account) is zeroed and the clerk named in 'CREATED BY' is JOHN_DOE_1. HAND-VERIFIED.",
  },
  // ── adapter: free-text (SYNTHETIC format-doc) ────────────────────────────────────────────
  {
    file: "synth-free-text-two-claims.txt",
    category: "adapter:free-text",
    status: "locked",
    drafts: [
      d("Unknown Payer", "575112", 120000, "2026-08-22", tag("free-text"), false),
      d("Unknown Payer", "883210", 95000, "2026-08-23", tag("free-text"), false),
    ],
    note: "Free-text prose remittance (Anew/Sherpa/TurnTime shape). order #575112 $1,200.00 + Order 883210 $950.00 HAND-VERIFIED (keyword-id form).",
  },
  {
    file: "synth-free-text-bare-hash-not-payment.txt",
    category: "adapter:free-text",
    status: "locked",
    drafts: [],
    note: "F3 regression: a bare '#10432 … $25 credit' (Ticket prose) must NOT parse — only the ORDER/LOAD keyword form is a claim. Zero drafts.",
  },
  {
    file: "synth-free-text-batch-cancelled-sibling.txt",
    category: "failure-class:decline-notice",
    status: "locked",
    drafts: [
      d("Unknown Payer", "575112", 120000, null, tag("free-text"), false),
      d("Unknown Payer", "778899", 52500, null, tag("free-text"), false),
    ],
    note: "COLLECTION-FIRST skeptic-catch: a BATCH remittance body mentioning a CANCELLED sibling (Load #100455) must still parse its PAID siblings ($1,200.00 + $525.00). The decline veto is SUBJECT-anchored, not per-body; the cancelled line is skipped per-line.",
  },
];
