/**
 * The five payer notices the 2026-09-10 billing audit found unread in the full mailbox —
 * acertus-voucher, carpool-remittance, ahx-payment, relay-payment, epaymanager-csv — plus the
 * free-text payment-assertion rule. The REAL documents are locked in the golden corpus; these
 * cases pin the edges the real sample does not exercise (duplicate rows, mixed DRYRUN rows,
 * shifted CSV rows, a second un-itemised invoice, the offer/rate-con/invoice-to-us vetoes).
 */
import { describe, it, expect } from "vitest";
import { acertusVoucherAdapter } from "./acertus-voucher";
import { carpoolRemittanceAdapter } from "./carpool-remittance";
import { ahxPaymentAdapter } from "./ahx-payment";
import { relayPaymentAdapter } from "./relay-payment";
import { epaymanagerCsvAdapter } from "./epaymanager-csv";
import { freeTextAdapter } from "./free-text";
import { dispatchAdapters } from "./index";
import { AMOUNT_TOKEN, AMOUNT_TOKEN_CENTS } from "./types";

const stated = (r: { rawExtract?: unknown }) => (r.rawExtract as { statedTotalCents?: number }).statedTotalCents;

describe("acertus-voucher", () => {
  const HEAD =
    "Paid To Remittance Note AMOUNT JKX LOGISTICS LLC Your electronic payment has been created for the orders below. $582.00 " +
    "Reference Number Payment Date Currency 00008873/297 6/19/2026 USD " +
    "Description Order ID Load ID Due Date Amount Due Payment Amount ";

  it("sums two identical rows of ONE order into one draft — intake de-dupes identical drafts, so two would lose a unit", () => {
    const rows = acertusVoucherAdapter.parse(HEAD + "17402165 6/18/2026 $291.00 $291.00 17402165 6/18/2026 $291.00 $291.00   Amount $582.00");
    expect(rows.map((r) => [r.claimedRef, r.amountCents])).toEqual([["17402165", 58200]]);
    expect((rows[0].rawExtract as { units: number }).units).toBe(2);
    expect(stated(rows[0])).toBe(58200);
    expect(rows[0].evidenceDate).toBe("2026-06-19");
  });

  it("skips a DRYRUN row but still reads the order rows beside it", () => {
    const rows = acertusVoucherAdapter.parse(HEAD + "DRYRUN 2/16/2026 $100.00 $100.00 17857393 8/16/2026 $417.10 $417.10   Amount $517.10");
    expect(rows.map((r) => [r.claimedRef, r.amountCents])).toEqual([["17857393", 41710]]);
    expect(stated(rows[0])).toBe(51710); // does NOT foot → the line-sum guard caps it for a human
  });

  it("takes the PAYMENT column (second amount), never Amount Due", () => {
    const rows = acertusVoucherAdapter.parse(HEAD + "17888525 8/22/2026 $325.00 $315.25   Amount $315.25");
    expect(rows[0].amountCents).toBe(31525);
  });

  it("ignores a second verbatim copy of the same table (text + html parts)", () => {
    const table = "16479841 3/18/2026 $276.45 $276.45   Amount $276.45 ";
    expect(acertusVoucherAdapter.parse(HEAD + table + HEAD + table)).toHaveLength(1);
  });

  it("returns nothing without the voucher's own column header", () => {
    expect(acertusVoucherAdapter.parse("order 17402165 6/18/2026 $291.00 $291.00")).toEqual([]);
  });

  it("reads a comma-less $1,000+ row — the old pattern skipped it and the voucher went unread", () => {
    const rows = acertusVoucherAdapter.parse(HEAD + "17888525 8/22/2026 $1500.00 $1455.00   Amount $1455.00");
    expect(rows.map((r) => [r.claimedRef, r.amountCents, stated(r)])).toEqual([["17888525", 145500, 145500]]);
  });
});

describe("carpool-remittance", () => {
  const DOC = (rows: string, total: string) =>
    "# Remittance Advice\n## Thank you for partnering with Carpool!\nTransaction ID:  136287\nSubmitted Date:  08/28/2026\n" +
    `Payment Total:  ${total}\n| Load        | Delivery Date | VIN(s)        | Amount Paid   |\n| :---------- |:------------- |:------------- |:------------- |\n${rows}`;

  it("reads every row of a multi-load advice with the submitted date", () => {
    const rows = carpoolRemittanceAdapter.parse(DOC("|311272|08/25/2026|1FTBF2BA3TED95405|$1,200.00\n|311273|08/25/2026|A79108A68133|$450.00", "$1,650.00"));
    expect(rows.map((r) => [r.claimedRef, r.amountCents, r.evidenceDate])).toEqual([
      ["311272", 120000, "2026-08-28"],
      ["311273", 45000, "2026-08-28"],
    ]);
    expect(stated(rows[0])).toBe(165000);
  });

  it("will not read a pipe table that is not a Carpool remittance advice", () => {
    expect(carpoolRemittanceAdapter.parse("| Load | Delivery Date | VIN(s) | Amount Paid |\n|311272|08/25/2026|X|$1,200.00")).toEqual([]);
  });
});

describe("ahx-payment", () => {
  const NOTICE = "You received a payment!\nLoad *#122833*\nManifest *#AHXM97720*\n*Company:* JKX Logistics LLC *Payment Method:* ACH *Payment Due Date:* 06/21/2026\nBilling Information Subtotal: $700     *Total:* $665";

  it("books the PAID total and records the fee — never the subtotal", () => {
    const [r] = ahxPaymentAdapter.parse(NOTICE);
    expect([r.claimedRef, r.amountCents, r.evidenceDate]).toEqual(["122833", 66500, "2026-06-21"]);
    expect((r.rawExtract as { feeCents: number }).feeCents).toBe(3500);
    expect((r.rawExtract as { manifest: string }).manifest).toBe("AHXM97720");
  });

  it("an AHX email without the payment headline (an offer, a dispatch) yields nothing", () => {
    expect(ahxPaymentAdapter.parse("*Load #122833* Description Total $700")).toEqual([]);
  });

  it("reads a comma-less $1,000+ amount whole — '$1475' is $1,475, never $147 (Opus review)", () => {
    const [r] = ahxPaymentAdapter.parse(NOTICE.replace("Subtotal: $700     *Total:* $665", "Subtotal: $1500     *Total:* $1475"));
    expect(r.amountCents).toBe(147500);
    expect((r.rawExtract as { feeCents: number }).feeCents).toBe(2500);
  });
});

describe("AMOUNT_TOKEN — an amount is read whole or not at all (D-2026-0910-22)", () => {
  const re = new RegExp(String.raw`\$\s*(${AMOUNT_TOKEN})`);
  const cents = new RegExp(String.raw`\$\s*(${AMOUNT_TOKEN_CENTS})`);

  it.each([
    ["$1475", "1475"],
    ["$1,475.00", "1,475.00"],
    ["Total amount $1400.00", "1400.00"],
    ["$500.00, paid 9/1", "500.00"],
    ["paid $500. Thanks", "500"],
    ["$12,345,678.90", "12,345,678.90"],
  ])("%s → %s", (text, token) => {
    expect(re.exec(text)?.[1]).toBe(token);
  });

  it.each(["$1,50", "$1500.5", "$1,500,00"])("refuses the half-read token %s instead of truncating it", (text) => {
    expect(re.exec(text)).toBeNull();
  });

  it("an amount with its cents is complete, so a PDF column glued onto it still reads (ATS 'SUV $500.00107059')", () => {
    expect(re.exec("SUV $500.00107059")?.[1]).toBe("500.00");
    expect(cents.exec("SUV $500.00107059")?.[1]).toBe("500.00");
  });

  it("the cents form needs its cents, and reads a comma-less row the old pattern skipped", () => {
    expect(cents.exec("$1500")).toBeNull();
    expect(cents.exec("17857393 8/16/2026 $1500.00 $1500.00")?.[1]).toBe("1500.00");
  });
});

describe("relay-payment", () => {
  const NOTICE = (invoices: string, rows: string, total: string) =>
    `uShip Logistics LLC A payment from uShip Logistics LLC is waiting for you! uShip Logistics LLC invited you to Relay to get paid quickly. ` +
    `Payment date Jul 14, 2026 Total amount ${total} Invoice ${invoices} Load number Amount ${rows} Accept Payment relaypayments.com`;

  it("groups per-vehicle rows into ONE draft per invoice at the summed amount", () => {
    const rows = relayPaymentAdapter.parse(NOTICE("260604151328HIKK ( 1 - 2 )", "260604151328HIKK - 2 $500.00 260604151328HIKK - 1 $500.00", "$1000.00"));
    expect(rows.map((r) => [r.payerLabel, r.claimedRef, r.amountCents, r.evidenceDate])).toEqual([
      ["uShip Logistics LLC", "260604151328HIKK", 100000, "2026-07-14"],
    ]);
  });

  it("reads a bare single-vehicle row beside a multi-vehicle invoice (the real 2026-07-13 notice)", () => {
    const rows = relayPaymentAdapter.parse(NOTICE("260527090639HIMM & 260604151328HIKK ( 1 - 2 )", "260604151328HIKK - 2 $500.00 260604151328HIKK - 1 $500.00 260527090639HIMM $400.00", "$1400.00"));
    expect(rows.map((r) => [r.claimedRef, r.amountCents])).toEqual([["260604151328HIKK", 100000], ["260527090639HIMM", 40000]]);
    expect(rows.every((r) => stated(r) === 140000)).toBe(true);
  });

  it("reads the 'has been paid' and 'completed' notices too, so they never fall to the LLM", () => {
    const table = "Payment date Aug 25, 2026 Total amount $500.00 Invoice 260724094821HIMM (1-2) Load number Amount 260724094821HIMM -2 $250.00 260724094821HIMM -1 $250.00 relaypayments.com";
    for (const head of [
      // the production blob shape: the poller prepends the Subject line, which repeats the headline
      "Subject: JKX LOGISTICS LLC has been paid $500.00 by uShip Logistics LLC\nuShip Logistics LLC uShip Logistics LLC [https://relaypaymentslogos.s3.amazonaws.com/x.png] JKX LOGISTICS LLC has been paid by uShip Logistics LLC Pay to JKX LOGISTICS LLC DOT # 3828932 ",
      "A payment from uShip Logistics LLC has been completed via ACH. ",
    ]) {
      expect(relayPaymentAdapter.parse(head + table).map((r) => [r.payerLabel, r.claimedRef, r.amountCents])).toEqual([["uShip Logistics LLC", "260724094821HIMM", 50000]]);
    }
  });
});

describe("epaymanager-csv", () => {
  const HEADER = '"Credit Date",Bank,"Payee Description","Amount Credited","Currency Type","Reference #","Voucher #","Carrier Reference #","Customer Reference #","System ID"';

  it("reads by header name and keeps the VIN-bearing customer reference as metadata", () => {
    const [r] = epaymanagerCsvAdapter.parse(`${HEADER}\n2026-08-18,"BANK OF AMERICA XXXXXXX811",,500.00,USD,1062849,4360176,,1C4PJXFN9SW664160,45172547`);
    expect([r.claimedRef, r.amountCents, r.evidenceDate]).toEqual(["1062849", 50000, "2026-08-18"]);
    expect((r.rawExtract as { customerReference: string }).customerReference).toBe("1C4PJXFN9SW664160");
  });

  it("skips a row whose cell count does not match the header instead of binding a shifted column", () => {
    expect(epaymanagerCsvAdapter.parse(`${HEADER}\n2026-08-18,BANK,OF AMERICA,,500.00,USD,1062849,4360176,,VIN,1`)).toEqual([]);
  });
});

describe("free-text — a payment claim must say money moved", () => {
  it("drops a load offer: 'posted at $575 … on load N'", () => {
    expect(freeTextAdapter.parse("help transporting a truck on load 16671327. This is currently posted at $575 and is a little negotiable.")).toEqual([]);
  });

  it("drops a load offer: 'paying $450 … on order N'", () => {
    expect(freeTextAdapter.parse("We need help transporting an Audi Q5 paying $450 on order 17541017 that must deliver by tomorrow")).toEqual([]);
  });

  it("drops a rate confirmation line and an invoice addressed to us", () => {
    expect(freeTextAdapter.parse("57704 LOAD # 57704 CHEVROLET $900.00 TOTAL PAY $900.00 PAYMENT TERMS ACH 10 business days")).toEqual([]);
    expect(freeTextAdapter.parse("Invoice # 203608584 DUE FROM REMIT PAYMENT TO … TOTAL $351.00")).toEqual([]);
  });

  it("accepts a check number written with a space after '#', rejects a promise and a bare signature", () => {
    expect(freeTextAdapter.parse("Order #12345 $500.00 — check # 1042 mailed 9/1.").map((r) => r.claimedRef)).toEqual(["12345"]);
    expect(freeTextAdapter.parse("Your invoice #4432 for $700.00 has been approved and will be paid on 9/15.")).toEqual([]);
    expect(freeTextAdapter.parse("Order #3376456 $400.00 - Sent from my iPhone")).toEqual([]);
  });

  it("still reads a real prose payment", () => {
    const [r] = freeTextAdapter.parse("We would like to inform you that we have sent you a payment of $400 for Order #3376456.");
    expect([r.claimedRef, r.amountCents]).toEqual(["3376456", 40000]);
  });

  const claims = (text: string) => freeTextAdapter.parse(text).map((r) => [r.claimedRef, r.amountCents]);

  it("reads a comma-less $1,000+ payment whole, and refuses a half-read amount (Opus review)", () => {
    expect(claims("We have sent you a payment of $1500 for Order #3376456.")).toEqual([["3376456", 150000]]);
    expect(claims("We have sent you a payment of $1500.5 for Order #3376456.")).toEqual([]);
  });

  it("a support footer's 'Need help?' on the same flattened line no longer vetoes a real payment", () => {
    expect(claims("We have sent you a payment of $500.00 for Load #123456. Need help? Contact support@payer.com")).toEqual([["123456", 50000]]);
  });

  it("keeps the broad offer vetoes the mailbox needs: 'paying' in any shape, 'need transport'", () => {
    expect(claims("Load 17811205 paying $500 via ACH on delivery")).toEqual([]);
    expect(claims("NEED TRANSPORT FOR AN AUDI Q5 order 17811205 $500 payment by ACH")).toEqual([]);
    // the real Fisher transport order: "the rate we are paying them" — not a payment
    expect(claims("Order #326210 $250.00 Carrier will not write the rate we are paying them or leave any paperwork showing the rate we paid.")).toEqual([]);
  });

  it("reads an id whole or not at all, and does not read label-word ids (measured: 1 cheque vs 19 false claims)", () => {
    // a Stripe receipt for our own ELD subscription — not invoice 99955
    expect(claims("Receipt number 2123-3903 Invoice #99955F4-0004 Date paid March 2, 2026 Total $58.07")).toEqual([]);
    expect(claims("Load assigned. Load Id: 107059 Total $500.00 payment ACH")).toEqual([]);
    expect(claims("CHECK# 8663 DATE 04/07/26 AMOUNT $450.00 REMITTANCE ADVICE LOAD ID 11312483")).toEqual([]);
  });

  it("drops a vendor's bill to us, a bank statement, and dispatch paperwork (Opus re-review shapes)", () => {
    expect(claims("INVOICE #1147 DE-RATE TRAILER GVWR PAID BY ZELLE TOTAL $132.96 Terms & Conditions Payment due upon delivery.")).toEqual([]);
    expect(claims("Account summary Beginning balance on July 1, 2026 $3,880.14 Deposits and other credits ATS LOGISTICS ORDER 107059")).toEqual([]);
    expect(claims("Order #55899 Rate $1,500.00 Payment Term: 2-DAY ACH")).toEqual([]);
    expect(claims("Load #107059 Total Cost: $500.00 To receive payment: send BOLs")).toEqual([]);
    expect(claims("Order #326210 Payment Type: Invoice. YOU WILL BE CHARGED $250.00 if the vehicle is dropped after hours")).toEqual([]);
  });

  it("dates a claim by its first REAL date — never an id's tail, and the payment date prose puts first", () => {
    const [a] = freeTextAdapter.parse("Payment was sent for order #002195-1 on 05/16/2026 in the amount of $1,600.00.");
    expect([a.claimedRef, a.evidenceDate]).toEqual(["002195-1", "2026-05-16"]);
    const [b] = freeTextAdapter.parse("On 09/05/2026 we sent payment for load #12345 delivered 08/20/2026 in the amount of $450.00");
    expect(b.evidenceDate).toBe("2026-09-05");
  });
});

describe("dispatch order", () => {
  it("routes an ACERTUS voucher to acertus-voucher, not to the ACV bill-line adapter or free-text", () => {
    const rows = dispatchAdapters("Payment Voucher Reference Number Payment Date Currency 00009183/360 8/17/2026 USD Description Order ID Load ID Due Date Amount Due Payment Amount 17857393 8/16/2026 $417.10 $417.10   Amount $417.10");
    expect(rows.map((r) => r.parsedBy)).toEqual(["adapter:acertus-voucher"]);
  });
});
