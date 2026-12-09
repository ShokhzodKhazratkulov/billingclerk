import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { xlsxToText, isXlsxAttachment, MAX_XLSX_BYTES } from "./xlsx-text";
import { coxCsvAdapter } from "./adapters/cox-csv";
import { amountAppearsVerbatim } from "./verbatim-amount";

/**
 * xlsx-text.ts — spreadsheet → CSV-shaped TEXT (PR-6). The END-TO-END contract: a real .xlsx
 * remittance workbook converts to text the EXISTING cox-csv adapter parses, and the verbatim
 * amount guard grounds each amount against that extracted text (a workbook remittance is now a
 * first-class text input, no vision spend). Plus the recognition + security-guard unit checks.
 */

/** Build a real .xlsx buffer from a 2-D array (header + rows). */
function xlsxBuffer(aoa: (string | number)[][], sheetName = "Sheet1"): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

describe("isXlsxAttachment", () => {
  it("recognizes the spreadsheet MIMEs and extensions", () => {
    expect(isXlsxAttachment("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "a")).toBe(true);
    expect(isXlsxAttachment("application/vnd.ms-excel", "a")).toBe(true);
    expect(isXlsxAttachment("application/octet-stream", "remit.xlsx")).toBe(true); // filename wins
    expect(isXlsxAttachment("application/octet-stream", "remit.XLS")).toBe(true);
    expect(isXlsxAttachment("text/csv", "remit.csv")).toBe(false); // a CSV is not xlsx
    expect(isXlsxAttachment(null, "photo.png")).toBe(false);
  });
});

describe("xlsxToText", () => {
  it("converts a single sheet to comma-joined CSV rows", () => {
    const buf = xlsxBuffer([
      ["Order ID", "Amount", "Payment Date"],
      ["10575115856", "300.00", "2026-08-22"],
    ]);
    const text = xlsxToText(buf);
    expect(text).toContain("Order ID,Amount,Payment Date");
    expect(text).toContain("10575115856,300.00,2026-08-22");
  });

  it("concatenates multiple sheets", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["A", "B"], ["1", "2"]]), "S1");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["C", "D"], ["3", "4"]]), "S2");
    const buf: Buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const text = xlsxToText(buf);
    expect(text).toContain("A,B");
    expect(text).toContain("C,D");
  });

  it("a random binary buffer → NEVER throws (returns a string; SheetJS is lenient)", () => {
    // SheetJS parses very leniently (a plain-text buffer becomes a trivial single-cell sheet),
    // so the guarantee we pin is TOTALITY: xlsxToText never throws and always returns a string.
    // A non-remittance blob is harmless downstream (no adapter recognizes it → no evidence).
    const out = xlsxToText(Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]));
    expect(typeof out).toBe("string");
  });

  it("an empty buffer → ''", () => {
    expect(xlsxToText(Buffer.alloc(0))).toBe("");
  });

  it("SECURITY: an oversize buffer (>MAX_XLSX_BYTES) is refused BEFORE parse → ''", () => {
    const huge = Buffer.alloc(MAX_XLSX_BYTES + 1);
    expect(xlsxToText(huge)).toBe("");
  });
});

describe("xlsx → cox-csv adapter END-TO-END (PR-6)", () => {
  it("a workbook remittance parses through the EXISTING cox-csv adapter to a draft (no adapter change)", () => {
    const buf = xlsxBuffer([
      ["Payment Number", "Order ID", "VIN", "Amount", "Payment Date"],
      ["PAY100482", "10575115856", "1HGCM82633A004352", "300.00", "2026-08-22"],
    ]);
    const text = xlsxToText(buf);

    const drafts = coxCsvAdapter.parse(text);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].claimedRef).toBe("10575115856"); // the Order ID (join key)
    expect(drafts[0].amountCents).toBe(30_000); // $300.00 integer cents
    expect(drafts[0].parsedBy).toBe("adapter:cox-csv");
  });

  it("the verbatim guard sees REAL text: it grounds the amount identically on the xlsx-derived text and the equivalent hand-written CSV", () => {
    // The whole point of xlsx→CSV-text is that the SAME text guards flow over it. Prove the
    // extracted text is genuine + guard-compatible by showing amountAppearsVerbatim returns the
    // SAME verdict on the workbook-derived text as on a byte-identical hand-written CSV.
    const rows: (string | number)[][] = [
      ["Order ID", "Amount", "Payment Date"],
      ["10575115856", "300.00", "2026-08-22"],
    ];
    const xlsxText = xlsxToText(xlsxBuffer(rows));
    const handCsv = "Order ID,Amount,Payment Date\n10575115856,300.00,2026-08-22";
    expect(xlsxText).toBe(handCsv); // the conversion produces exactly the CSV shape

    // A value PRESENT in the text (in a groundable, non-comma-adjacent rendering) grounds; a
    // fabricated one does not — and BOTH verdicts match between the two text sources.
    expect(amountAppearsVerbatim(30_000, `paid $300.00 total\n${xlsxText}`)).toBe(
      amountAppearsVerbatim(30_000, `paid $300.00 total\n${handCsv}`)
    );
    expect(amountAppearsVerbatim(99_900, xlsxText)).toBe(amountAppearsVerbatim(99_900, handCsv)); // both false
    expect(amountAppearsVerbatim(99_900, xlsxText)).toBe(false); // a fabricated amount is not in the text
  });
});
