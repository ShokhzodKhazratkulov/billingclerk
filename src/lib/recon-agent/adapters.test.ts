import { describe, it, expect } from "vitest";
import { coxCsvAdapter } from "./adapters/cox-csv";
import { synginVendpymtAdapter } from "./adapters/syngin-vendpymt";
import { htmlVoucherAdapter } from "./adapters/html-voucher";
import { freeTextAdapter } from "./adapters/free-text";
import { acertusConfirmationAdapter } from "./adapters/acertus-confirmation";
import { acvVoucherAdapter } from "./adapters/acv-voucher";
import { montwayReplyAdapter } from "./adapters/montway-reply";
import { superpayNoticeAdapter } from "./adapters/superpay-notice";
import { dispatchAdapters } from "./adapters";
import { parseAmountAtBoundary, parseDateAtBoundary } from "./adapters/types";
import { normalizeRef } from "./normalize";

describe("acertus-confirmation adapter (precision-v2) — subject is the only datum", () => {
  it("extracts the order id from the ACERTUS payment-confirmation subject; amount is NULL", () => {
    const blob =
      "Subject: 17532633 - ACERTUS Peace of Mind Payment Confirmation\nPAYMENT IS ON THE WAY\nThank you for submitting your paperwork.";
    const rows = acertusConfirmationAdapter.parse(blob);
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("17532633");
    expect(rows[0].amountCents).toBeNull(); // NEVER fabricate an amount (C-5)
    expect(rows[0].payerLabel).toBe("Acertus");
  });
  it("also matches a bare subject line (no 'Subject:' prefix)", () => {
    const rows = acertusConfirmationAdapter.parse("17581369 - ACERTUS Peace of Mind Payment Confirmation");
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("17581369");
  });
  it("returns [] for an ACERTUS ops subject (dispatch/status/maintenance)", () => {
    expect(acertusConfirmationAdapter.parse("Subject: ACERTUS Documentation - Order 17532633")).toEqual([]);
    expect(acertusConfirmationAdapter.parse("Subject: 17585493 - Status Update")).toEqual([]);
  });
});

describe("montway-reply adapter (precision-v2) — order id in subject, paid-date in body", () => {
  it("extracts the Order # and paid date from a Montway paid reply; amount is NULL", () => {
    const blob =
      "Subject: Re: Your invoice #jkx-5099 for Order #002113-1\nHi,\nThis order has already been processed and *paid* on *05/22/26. *";
    const rows = montwayReplyAdapter.parse(blob);
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("002113-1");
    expect(rows[0].amountCents).toBeNull();
    expect(rows[0].evidenceDate).toBe("2026-05-22");
    expect(rows[0].payerLabel).toBe("Montway Auto Transport");
  });
  it("returns [] when the reply has no paid-date phrase (not yet paid)", () => {
    expect(montwayReplyAdapter.parse("Subject: Re: Your invoice #jkx-5099 for Order #002113-1\nWe are reviewing.")).toEqual(
      []
    );
  });
  it("NORMALIZE-REF REGRESSION: the Montway order id '002113-1' keeps its leading zeros AND dash", () => {
    // A load exists with the EXACT '002113-1' shape — normalizeRef must NOT strip either.
    expect(normalizeRef("002113-1")).toBe("002113-1");
    expect(normalizeRef("002195-1")).toBe("002195-1");
  });
});

describe("parseAmountAtBoundary — money at the adapter boundary (C-5)", () => {
  it("parses a dollars token to integer cents", () => {
    expect(parseAmountAtBoundary("300.00")).toEqual({ cents: 30_000 });
    expect(parseAmountAtBoundary("$1,200.00")).toEqual({ cents: 120_000 });
  });
  it("absent/blank → null cents (named no amount, NEVER 0)", () => {
    expect(parseAmountAtBoundary(null)).toEqual({ cents: null });
    expect(parseAmountAtBoundary("")).toEqual({ cents: null });
    expect(parseAmountAtBoundary("   ")).toEqual({ cents: null });
  });
  it("present-but-garbage → reject with a reason (never a fabricated $0)", () => {
    const r = parseAmountAtBoundary("12-15-2026");
    expect(r.cents).toBeNull();
    expect(r.reject).toMatch(/unreadable/);
    // A $0 is garbage too (toCentsStrict rejects non-positive).
    expect(parseAmountAtBoundary("0.00").reject).toBeTruthy();
  });
});

describe("parseDateAtBoundary — loose date → YYYY-MM-DD", () => {
  it("parses ISO, US M/D/Y, and 2-digit years", () => {
    expect(parseDateAtBoundary("2026-08-22")).toBe("2026-08-22");
    expect(parseDateAtBoundary("8/22/2026")).toBe("2026-08-22");
    expect(parseDateAtBoundary("08-22-26")).toBe("2026-08-22");
  });
  it("rejects impossible dates; absent → null", () => {
    expect(parseDateAtBoundary("2026-02-30")).toBeNull();
    expect(parseDateAtBoundary(null)).toBeNull();
    expect(parseDateAtBoundary("not a date")).toBeNull();
  });
});

describe("cox-csv adapter (Manheim/Ready Supplier Details Letter)", () => {
  const text = `Payment Number,Order ID,VIN,Amount,Payment Date
PAY100482,10575115856,1HGCM82633A004352,300.00,2026-08-22
PAY100483,10575111367,1FTFW1ET5DFC12345,450.50,2026-08-22`;

  it("parses each data row: order id as ref, amount as cents, date", () => {
    const rows = coxCsvAdapter.parse(text);
    expect(rows).toHaveLength(2);
    expect(rows[0].claimedRef).toBe("10575115856");
    expect(rows[0].amountCents).toBe(30_000);
    expect(rows[0].evidenceDate).toBe("2026-08-22");
    expect(rows[0].parsedBy).toBe("adapter:cox-csv");
    expect(rows[1].amountCents).toBe(45_050);
  });

  // ── REAL Supplier Details Letter shape (billing audit 2026-08-17) ──────────────────────
  // Three defects in one captured document; each assertion below is one of them.
  const REAL_SHAPE = [
    "Supplier Name,Supplier #,Supplier Site,Payment Number,Payment Date,Payment Currency,Payment Amount,Invoice Number,Invoice Description,Invoice Date,Invoice Amount,Invoice Currency,Inv Amount Withheld,Inv Discount Taken,Inv Amount Paid,Line Amount,Line Description,VIN,Work Order,PO #,Contractor,Week Ending,",
    "JKX LOGISTICS LLC - PA,90281,RDY-PA-PHILAD-1,63017093,14-AUG-26,USD,1550.00,10639029730\t,2HKRW6H39KH214904 Operable,13-AUG-26,550.00,USD,,0.00,550.00,550.00,BASE,2HKRW6H39KH214904,,,,,",
    "JKX LOGISTICS LLC - PA,90281,RDY-PA-PHILAD-1,63017093,14-AUG-26,USD,1550.00,10638608317\t,1FT8W4DT3TEC75205 Operable,13-AUG-26,1000.00,USD,,0.00,1000.00,1000.00,BASE,1FT8W4DT3TEC75205,,,,,",
  ].join("\n");

  it("a stray TAB inside a CSV cell does NOT shift the columns (one delimiter per document)", () => {
    // The Invoice Number cell ends in a tab. Splitting on comma AND tab produced 24 cells
    // against a 23-cell header, so every column from 8 on shifted and the ref landed on the VIN.
    const rows = coxCsvAdapter.parse(REAL_SHAPE);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.claimedRef)).toEqual(["10639029730", "10638608317"]);
  });

  it("takes the ROW's paid amount, never the letter's BATCH Payment Amount", () => {
    // "Payment Amount" (1550.00) is the whole ACH and repeats on every row; the row's own money
    // is "Inv Amount Paid". Reading the first amount-ish column booked $1,550 twice.
    const rows = coxCsvAdapter.parse(REAL_SHAPE);
    expect(rows.map((r) => r.amountCents)).toEqual([55_000, 100_000]);
    // The rows cross-foot to the batch total the document itself prints.
    expect(rows.reduce((sum, r) => sum + (r.amountCents ?? 0), 0)).toBe(155_000);
  });

  it("joins on Invoice Number when the letter's Work Order column is blank", () => {
    const rows = coxCsvAdapter.parse(REAL_SHAPE);
    expect(rows[0].rawExtract).toMatchObject({ refColumn: "invoice", amountColumn: "row-paid" });
  });

  it("still prefers an explicit Order ID over the invoice number when the row has one", () => {
    const withOrder = [
      "Payment Number,Order ID,Invoice Number,Inv Amount Paid,Payment Date",
      "PAY1,10575115856,INV-9,300.00,2026-08-22",
    ].join("\n");
    const rows = coxCsvAdapter.parse(withOrder);
    expect(rows[0].claimedRef).toBe("10575115856");
    expect(rows[0].rawExtract).toMatchObject({ refColumn: "order" });
  });

  it("maps columns by HEADER name (order-independent)", () => {
    const reordered = `VIN,Amount,Order ID,Payment Date
1HGCM82633A004352,300.00,10575115856,2026-08-22`;
    const rows = coxCsvAdapter.parse(reordered);
    expect(rows[0].claimedRef).toBe("10575115856");
    expect(rows[0].amountCents).toBe(30_000);
  });

  it("skips a row with a blank Order ID (unmatchable — roadmap §3)", () => {
    const withBlank = `Payment Number,Order ID,Amount
PAY1,,300.00
PAY2,10575115856,300.00`;
    const rows = coxCsvAdapter.parse(withBlank);
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("10575115856");
  });

  it("drops a row with a garbage amount, never a $0 (C-5)", () => {
    const bad = `Order ID,Amount
10575115856,notmoney`;
    expect(coxCsvAdapter.parse(bad)).toHaveLength(0);
  });

  it("returns [] for text that is not a Cox CSV", () => {
    expect(coxCsvAdapter.parse("just a sentence about nothing")).toEqual([]);
    expect(coxCsvAdapter.parse("")).toEqual([]);
  });

  it("does NOT claim a generic CSV with only a bare Payment/Pay + Total header (F4)", () => {
    // An unrelated accounting export: pay-ref alone (no broker Order ID) must NOT be
    // recognized as a Cox letter — it falls through to a more-specific adapter / LLM.
    const generic = `Payee,Payment,Total
Acme Corp,PAY55,300.00`;
    expect(coxCsvAdapter.parse(generic)).toEqual([]);
  });

  it("still parses a proper Cox header (Payment Number + Order ID + Amount)", () => {
    const cox = `Payment Number,Order ID,Amount
PAY100482,10575115856,300.00`;
    const rows = coxCsvAdapter.parse(cox);
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("10575115856");
    expect(rows[0].amountCents).toBe(30_000);
  });

  it("DROPS a row truncated before the amount column instead of booking null-amount (F5)", () => {
    // A row cut off after the Order ID (or a mis-split via an unquoted comma) is a
    // corrupt parse — NOT a genuinely amount-less remittance. It must be dropped, never
    // pushed as an amountCents:null held row.
    const truncated = `Payment Number,Order ID,VIN,Amount,Payment Date
PAY100482,10575115856,1HGCM82633A004352,300.00,2026-08-22
PAY100483,10575115857`;
    const rows = coxCsvAdapter.parse(truncated);
    expect(rows).toHaveLength(1); // only the well-formed row survives
    expect(rows[0].claimedRef).toBe("10575115856");
    expect(rows.some((r) => r.claimedRef === "10575115857")).toBe(false);
  });

  it("keeps a genuinely amount-less row (present-but-empty amount cell) as null-amount", () => {
    // A row that DOES reach the amount column but leaves it blank is a legitimate
    // no-amount remittance (held downstream) — distinct from the truncation above.
    const emptyAmount = `Payment Number,Order ID,Amount,Payment Date
PAY100482,10575115856,,2026-08-22`;
    const rows = coxCsvAdapter.parse(emptyAmount);
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("10575115856");
    expect(rows[0].amountCents).toBeNull();
  });
});

describe("syngin-vendpymt adapter", () => {
  const text = `Syngin Payment Advice
VENDPYMT0098231  Order 10233145  $450.00  08/19/2026
VENDPYMT0098232  Order 10233146  $525.00  08/19/2026`;

  it("parses the ORDER id (not the VENDPYMT number) as the ref", () => {
    const rows = synginVendpymtAdapter.parse(text);
    expect(rows).toHaveLength(2);
    expect(rows[0].claimedRef).toBe("10233145");
    expect(rows[0].amountCents).toBe(45_000);
    expect(rows[0].evidenceDate).toBe("2026-08-19");
    expect(rows[0].parsedBy).toBe("adapter:syngin-vendpymt");
  });

  it("returns [] when there is no VENDPYMT token", () => {
    expect(synginVendpymtAdapter.parse("Order 10233145 $450.00")).toEqual([]);
  });

  // ── BATCH-TOTAL REGRESSION (audit 2026-08-03) ─────────────────────────────────────────
  // The REAL advice carries ONE VENDPYMT token in its header and a Transaction-Detail table
  // whose rows have none. The old row-must-carry-VENDPYMT parser emitted a SINGLE draft that
  // paired the first row's ref with the header's BATCH TOTAL — a $1,200 load "paid" $6,600.
  describe("real multi-row advice (header VENDPYMT + Transaction Detail table)", () => {
    const advice = [
      "Remittance ACH REMITTANCE ADVICE Payment Amount $6,600.00 Payment Detail",
      "REFERENCE NUMBER COMPANY NAME VENDPYMT190392 Syngin Technology LLC PAYMENT DATE 07/31/2026",
      "Transaction Detail DATE REFERENCE DESCRIPTION ORIGINAL AMOUNT AMOUNT DUE DISCOUNT PAYMENT AMOUNT",
      "07/28/2026 10397324 1FDUF4GY7BEA 38135 $1,200.00 $1,200.00 $1,200.00",
      "07/28/2026 10396551 1FT7W2B63ME D57255 $600.00 $600.00 $600.00",
      "07/30/2026 10397323 1FT7X2B69HEB 90001 $300.00 $300.00 $300.00",
      "TOTAL $2,100.00",
    ].join("\n");

    it("emits ONE draft PER ROW, each with its OWN amount — never the batch total", () => {
      const rows = synginVendpymtAdapter.parse(advice);
      expect(rows).toHaveLength(3);
      expect(rows.map((r) => r.claimedRef)).toEqual(["10397324", "10396551", "10397323"]);
      expect(rows.map((r) => r.amountCents)).toEqual([120_000, 60_000, 30_000]);
      // The header's $6,600 batch total must appear on NO draft.
      expect(rows.some((r) => r.amountCents === 660_000)).toBe(false);
    });

    it("takes the LAST money column as the payment amount (DISCOUNT may be blank)", () => {
      const rows = synginVendpymtAdapter.parse(advice);
      expect(rows[0].amountCents).toBe(120_000);
      expect((rows[0].rawExtract as { amountColumns: string[] }).amountColumns).toHaveLength(3);
    });

    it("stamps the advice TOTAL on every row so the line-sum guard can cross-foot", () => {
      const rows = synginVendpymtAdapter.parse(advice);
      for (const r of rows) expect((r.rawExtract as { statedTotalCents: number }).statedTotalCents).toBe(210_000);
      expect(rows.reduce((n, r) => n + (r.amountCents ?? 0), 0)).toBe(210_000);
    });

    it("reads each row's own date, falling back to the advice PAYMENT DATE", () => {
      const rows = synginVendpymtAdapter.parse(advice);
      expect(rows.map((r) => r.evidenceDate)).toEqual(["2026-07-28", "2026-07-28", "2026-07-30"]);
    });

    it("still parses the legacy per-row VENDPYMT shape (no table present)", () => {
      const rows = synginVendpymtAdapter.parse(text);
      expect(rows).toHaveLength(2);
      expect(rows[0].claimedRef).toBe("10233145");
    });
  });
});

describe("html-voucher adapter — NEWLINE-separated cells (the roadmap gotcha)", () => {
  // CarsArrive/Acertus/ACV: cells arrive on CONSECUTIVE lines (label, then value).
  const text = `Order ID
17071265
VIN
1FTFW1ET5DFC12345
Amount
$200.00
Payment Date
08/20/2026
Order ID
17071266
Amount
$120.10
Payment Date
08/20/2026`;

  it("segments two vouchers on the repeated Order-ID label + pairs label→value", () => {
    const rows = htmlVoucherAdapter.parse(text);
    expect(rows).toHaveLength(2);
    expect(rows[0].claimedRef).toBe("17071265");
    expect(rows[0].amountCents).toBe(20_000);
    expect(rows[0].evidenceDate).toBe("2026-08-20");
    expect(rows[1].claimedRef).toBe("17071266");
    expect(rows[1].amountCents).toBe(12_010);
    expect(rows[0].parsedBy).toBe("adapter:html-voucher");
  });

  it("skips an ACV VIN-only voucher with no Order ID (unmatchable)", () => {
    const vinOnly = `VIN
1FTFW1ET5DFC12345
Amount
$200.00`;
    expect(htmlVoucherAdapter.parse(vinOnly)).toEqual([]);
  });

  it("returns [] for an inline CSV (no label/value pairing)", () => {
    expect(htmlVoucherAdapter.parse("Order ID,Amount\n17071265,200.00")).toEqual([]);
  });

  it("a blank Order-ID cell does NOT steal the next label as its ref or desync the paste (F2)", () => {
    // The second voucher's Order ID cell is EMPTY (blank-filtered away), so the second
    // `Order ID` label is immediately followed by the next field's `Amount` label. The
    // parser must NOT (a) book "Amount" as a bogus ref, nor (b) lose the real $120.10.
    const withBlankId = `Order ID
17071265
Amount
$200.00
Order ID
Amount
$120.10
Payment Date
08/20/2026`;
    const rows = htmlVoucherAdapter.parse(withBlankId);
    // Only the first (well-formed) voucher survives; the blank-id voucher is dropped as
    // unmatchable — NOT a fabricated claimedRef="Amount".
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("17071265");
    expect(rows[0].amountCents).toBe(20_000);
    expect(rows.some((r) => r.claimedRef === "Amount")).toBe(false);
  });
});

describe("free-text adapter (Anew/Sherpa/TurnTime)", () => {
  const text = `Hi, payment was sent on 8/22/2026 for order #575112 in the amount of $1,200.00.
Order 883210 was also paid, $950.00, on 08/23/2026.`;

  it("requires an order-id token AND a $-amount in the same line", () => {
    const rows = freeTextAdapter.parse(text);
    expect(rows).toHaveLength(2);
    expect(rows[0].claimedRef).toBe("575112");
    expect(rows[0].amountCents).toBe(120_000);
    expect(rows[0].evidenceDate).toBe("2026-08-22");
    expect(rows[1].claimedRef).toBe("883210");
    expect(rows[1].amountCents).toBe(95_000);
    expect(rows[0].parsedBy).toBe("adapter:free-text");
  });

  it("skips a line with a $-amount but no order id (not a per-load claim)", () => {
    expect(freeTextAdapter.parse("We paid you $500.00 last week, thanks.")).toEqual([]);
  });

  it("skips a line with an order id but no $-amount", () => {
    expect(freeTextAdapter.parse("Order #575112 was delivered on time.")).toEqual([]);
  });

  it("returns [] for ordinary prose (falls through to the LLM fallback)", () => {
    expect(freeTextAdapter.parse("Thanks for the update, talk soon.")).toEqual([]);
  });

  it("does NOT fire on prose with a bare #id and an unrelated $amount (F3)", () => {
    // A support/notification line with a `#id` token and an incidental `$amount` is
    // NOT a per-load payment claim — it must escalate to the LLM, not manufacture a
    // claimedRef="10432", amountCents=2500 card.
    expect(freeTextAdapter.parse("Ticket #10432 resolved — your $25 credit is applied.")).toEqual([]);
    expect(freeTextAdapter.parse("See ticket #55501, refund of $19.99 processed.")).toEqual([]);
  });

  it("still fires on the explicit keyword form (#-optional) with a $amount", () => {
    const rows = freeTextAdapter.parse("Ref #10432 paid, $25.00.");
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("10432");
    expect(rows[0].amountCents).toBe(2_500);
  });

  it("NEGATIVE-OUTCOME veto: a declined-request notice yields ZERO rows (prod 2026-07-11)", () => {
    // Verbatim shape of the live Super-Dispatch decline that fabricated a $550 evidence
    // row: load id + payment word + $-amount present, but "was declined" = no money moved.
    const decline = [
      "Subject: Your request for Load 5682436 was declined",
      "Your request for Load 5682436",
      "was declined",
      "Reason",
      "Broker/Shipper did not provide a reason",
      "Load ID 5682436 Requested Payment $550",
      "Direct deposit · 2 Business Days",
    ].join("\n");
    expect(freeTextAdapter.parse(decline)).toEqual([]);
  });

  it("NEGATIVE-OUTCOME veto: 'payment request rejected' with keyword-id+$ on one line yields ZERO rows", () => {
    expect(
      freeTextAdapter.parse("Your payment request was rejected for Order #575112, requested $1,200.00.")
    ).toEqual([]);
  });

  it("a POSITIVE payment claim is untouched by the veto (no 'declined' anywhere)", () => {
    const rows = freeTextAdapter.parse("Payment was sent for order #575112, $1,200.00.");
    expect(rows).toHaveLength(1);
  });

  it("BATCH remittance with a declined sibling LINE keeps its paid siblings (skeptic-caught recall trap)", () => {
    // The veto is headline-anchored + per-line — a mid-body declined/cancelled line-item
    // must never discard the real payments around it (that whole-blob drop lost $2,675 of
    // real remittances in the skeptic's measured scenario).
    const blob = [
      "Subject: Weekly Remittance Advice",
      "Load #575112 paid $1,200.00",
      "Payment for load #100455 was declined - no payment",
      "Load #778899 paid $525.00",
    ].join("\n");
    const rows = freeTextAdapter.parse(blob);
    expect(rows.map((r) => r.claimedRef)).toEqual(["575112", "778899"]);
  });
});

describe("acv-voucher adapter — bill-line table, NOT the header Reference Number (wrong-field miss, prod 2026-07-11)", () => {
  // Verbatim shape of the live voucher whose header ref ("00023657/207") the LLM fallback
  // extracted instead of the bill line — $440 for load 15828098 sat unmatched.
  const singleLine = [
    "Bill To    Remittance Note    AMOUNT",
    "JKX Logistics LLC",
    "1900 Nester Place Apt 15",
    "Philadelphia PA 19115",
    "United States    Payment will be credited to your bank account.    $440.00",
    "Reference Number    Payment Date    Currency",
    "00023657/207    7/9/2026    USD",
    "Date    Bill #    Order ID    VIN    Make    Model    Amount Due    Payment Amt",
    "7/8/2026    Bill #15828098-T    98599148    2LMPJ8KP2MBL18338    Lincoln    Nautilus    $440.00    $440.00",
    "     Amount    $440.00",
  ].join("\n");

  it("extracts the BILL line (ref 15828098-T, $440), never the header ref", () => {
    const rows = acvVoucherAdapter.parse(singleLine);
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("15828098-T"); // normalizeRef strips -T downstream
    expect(rows[0].amountCents).toBe(44_000); // Payment Amt (last $ on the line)
    expect(rows[0].evidenceDate).toBe("2026-07-09"); // header Payment Date, not the line date
    expect(rows[0].parsedBy).toBe("adapter:acv-voucher");
    const raw = rows[0].rawExtract as { headerReference?: string; vin?: string };
    expect(raw.headerReference).toBe("00023657/207"); // audit only, never the key
    expect(raw.vin).toBe("2LMPJ8KP2MBL18338");
  });

  it("extracts ONE row PER bill line (the two-bill ACV voucher, ref 00023675/269)", () => {
    const twoLine = [
      "Reference Number    Payment Date    Currency",
      "00023675/269    7/10/2026    USD",
      "Date    Bill #    Order ID    VIN    Make    Model    Amount Due    Payment Amt",
      "7/9/2026    Bill #15810913-T    57475271    5FNYF6H69MB070665    Honda    Pilot    $500.00    $500.00",
      "7/9/2026    Bill #15751635-T    98102440    JHMFC1F38JX000683    Honda    Civic    $650.00    $650.00",
      "     Amount    $1,150.00",
    ].join("\n");
    const rows = acvVoucherAdapter.parse(twoLine);
    expect(rows.map((r) => [r.claimedRef, r.amountCents])).toEqual([
      ["15810913-T", 50_000],
      ["15751635-T", 65_000],
    ]);
    // The $1,150.00 TOTAL line has no "Bill #" → never a row (grand-total-anchor trap).
  });

  it("returns [] on a voucher-less text (no Bill # token)", () => {
    expect(acvVoucherAdapter.parse("Reference Number 00023657/207 paid $440.00")).toEqual([]);
  });

  it("dispatch order: the acv-voucher claims the blob BEFORE free-text/llm", () => {
    const rows = dispatchAdapters(singleLine);
    expect(rows[0]?.parsedBy).toBe("adapter:acv-voucher");
  });

  // ── PR-3 guard 2: STATED TOTAL cross-foot ────────────────────────────────────────────
  it("stamps the voucher's STATED total (Amount $440.00) on the line row (guard 2 metadata)", () => {
    const rows = acvVoucherAdapter.parse(singleLine);
    const raw = rows[0].rawExtract as { statedTotalCents?: number };
    expect(raw.statedTotalCents).toBe(44_000); // the "     Amount    $440.00" total line
  });

  it("line-sum VERIFIES: the two bill lines ($500 + $650) cross-foot to the stated $1,150.00", () => {
    const twoLine = [
      "Reference Number    Payment Date    Currency",
      "00023675/269    7/10/2026    USD",
      "Date    Bill #    Order ID    VIN    Make    Model    Amount Due    Payment Amt",
      "7/9/2026    Bill #15810913-T    57475271    5FNYF6H69MB070665    Honda    Pilot    $500.00    $500.00",
      "7/9/2026    Bill #15751635-T    98102440    JHMFC1F38JX000683    Honda    Civic    $650.00    $650.00",
      "     Amount    $1,150.00",
    ].join("\n");
    const rows = acvVoucherAdapter.parse(twoLine);
    const total = (rows[0].rawExtract as { statedTotalCents?: number }).statedTotalCents;
    expect(total).toBe(115_000);
    const sum = rows.reduce((s, r) => s + (r.amountCents ?? 0), 0);
    expect(sum).toBe(total); // guard 2's cross-foot passes — no mis-map
  });

  it("line-sum CATCHES a mis-mapped column: reading Amount Due instead of Payment Amt breaks the cross-foot", () => {
    // A HYPOTHETICAL voucher where the two lines' EXTRACTED amounts (the LAST $ column) sum
    // to more than the stated total — exactly the whole-table mis-map guard 2 exists to flag.
    const mismatched = [
      "Reference Number    Payment Date    Currency",
      "00099999/001    7/10/2026    USD",
      "Date    Bill #    Order ID    VIN    Make    Model    Amount Due    Payment Amt",
      "7/9/2026    Bill #15810913-T    57475271    5FNYF6H69MB070665    Honda    Pilot    $500.00    $500.00",
      "7/9/2026    Bill #15751635-T    98102440    JHMFC1F38JX000683    Honda    Civic    $650.00    $650.00",
      "     Amount    $500.00",
    ].join("\n");
    const rows = acvVoucherAdapter.parse(mismatched);
    const total = (rows[0].rawExtract as { statedTotalCents?: number }).statedTotalCents;
    const sum = rows.reduce((s, r) => s + (r.amountCents ?? 0), 0);
    expect(total).toBe(50_000);
    expect(sum).not.toBe(total); // $1,150 line-sum != $500 stated → guard 2 taints the blob
  });
});

describe("dispatchAdapters — most-specific-first", () => {
  it("routes a Cox CSV to cox-csv", () => {
    const rows = dispatchAdapters("Order ID,Amount\n10575115856,300.00");
    expect(rows[0].parsedBy).toBe("adapter:cox-csv");
  });
  it("routes a VENDPYMT table to syngin", () => {
    const rows = dispatchAdapters("VENDPYMT001 Order 10233145 $450.00 08/19/2026");
    expect(rows[0].parsedBy).toBe("adapter:syngin-vendpymt");
  });
  it("routes a free-text claim to free-text (least specific, last)", () => {
    const rows = dispatchAdapters("payment sent for order #575112, $1,200.00");
    expect(rows[0].parsedBy).toBe("adapter:free-text");
  });
  it("returns [] when NO adapter matches (→ LLM fallback signal)", () => {
    expect(dispatchAdapters("random unrelated text with no payment")).toEqual([]);
  });
});

// ── SuperPay notice (audit 2026-08-03, owner-caught) ─────────────────────────────────────
// Many brokers settle through Super Dispatch rather than sending their own remittance. One
// sentence carries all three signals, so this is the cleanest evidence any payer produces —
// and it was invisible end to end until this adapter and the gate/markup fixes landed.
describe("superpay-notice adapter", () => {
  const notice = [
    "You got SuperPaid!",
    "Cha-Ching, JKX LOGISTICS LLC!",
    "You received $500.00 from MBA Logistics LLC for delivering Load ID: 51735",
  ].join("\n");

  it("reads the amount, the BROKER, and our load id", () => {
    const rows = superpayNoticeAdapter.parse(notice);
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("51735");
    expect(rows[0].amountCents).toBe(50_000);
    // The payer is the broker who owes us — never Super Dispatch, which is only the rails.
    expect(rows[0].payerLabel).toBe("MBA Logistics LLC");
    expect(rows[0].parsedBy).toBe("adapter:superpay-notice");
  });

  it("names NO date — the notice states none and one must never be invented", () => {
    expect(superpayNoticeAdapter.parse(notice)[0].evidenceDate).toBeNull();
  });

  it("handles an alphanumeric load id", () => {
    const rows = superpayNoticeAdapter.parse(
      "You got SuperPaid! You received $550.00 from Lube Avto Shipping LLC for delivering Load ID: D15180"
    );
    expect(rows[0].claimedRef).toBe("D15180");
    expect(rows[0].amountCents).toBe(55_000);
  });

  it("does not emit the same payment twice when the body repeats it", () => {
    expect(superpayNoticeAdapter.parse(`${notice}\n${notice}`)).toHaveLength(1);
  });

  it("returns [] without the SuperPay signature", () => {
    expect(superpayNoticeAdapter.parse("You received $500.00 from MBA for delivering Load ID: 51735")).toEqual([]);
  });

  it("returns [] for a SuperPay LOAD OFFER (no payment sentence)", () => {
    expect(
      superpayNoticeAdapter.parse("Book SuperPay Loads on Super Loadboard Now! Load offer from MBA Logistics LLC: 51735")
    ).toEqual([]);
  });
});
