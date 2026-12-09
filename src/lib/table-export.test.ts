import { describe, it, expect } from "vitest";
import { csvEscape, exportFileName, withMoneyNotices } from "./table-export";

describe("withMoneyNotices", () => {
  it("prefixes the export with each reason so a blank money cell is never read as zero", () => {
    const csv = withMoneyNotices("Order ID,Rate\nORD-1,\n", [
      "Report Trip trip-1 compensation does not reconcile",
    ]);
    expect(csv.split("\n")[0]).toBe("Money notice,Report Trip trip-1 compensation does not reconcile");
    expect(csv).toContain("\n\nOrder ID,Rate");
  });

  it("escapes a notice containing a comma and leaves a clean export untouched", () => {
    expect(withMoneyNotices("a\n", ["one, two"])).toContain('Money notice,"one, two"');
    expect(withMoneyNotices("Order ID\nORD-1", [])).toBe("Order ID\nORD-1");
  });
});

describe("csvEscape (RFC 4180)", () => {
  it("leaves plain fields untouched", () => {
    expect(csvEscape("Acme Freight")).toBe("Acme Freight");
  });
  it("quotes and doubles internal quotes", () => {
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
  });
  it("quotes fields with commas or newlines", () => {
    expect(csvEscape("a,b")).toBe('"a,b"');
    expect(csvEscape("a\nb")).toBe('"a\nb"');
  });
});

// CSV formula/DDE injection guard (audit #43). An attacker-influenceable
// string (customerName/origin from a Telegram rate-con) starting with
// =, +, -, @ is interpreted as a formula by Excel/Sheets — must be prefixed
// with a leading apostrophe so it round-trips as literal text.
describe("csvEscape — formula/DDE injection guard", () => {
  it("prefixes a leading '=' with an apostrophe", () => {
    expect(csvEscape("=HYPERLINK(evil.com)")).toBe("'=HYPERLINK(evil.com)");
  });
  it("prefixes a leading '+'", () => {
    expect(csvEscape("+1")).toBe("'+1");
  });
  it("prefixes a leading '-'", () => {
    expect(csvEscape("-5")).toBe("'-5");
  });
  it("prefixes a leading '@'", () => {
    expect(csvEscape("@x")).toBe("'@x");
  });
  it("leaves a normal value unchanged", () => {
    expect(csvEscape("Acme Freight")).toBe("Acme Freight");
  });
  it("a formula-leading value that also needs quoting (comma) is prefixed AND quoted", () => {
    expect(csvEscape("=SUM(a,b)")).toBe('"\'=SUM(a,b)"');
  });
});

describe("exportFileName", () => {
  it("uses <key>-<YYYY-MM-DD>.csv", () => {
    const d = new Date("2026-07-03T15:00:00Z");
    expect(exportFileName("billing-all-v2", d)).toBe("billing-all-v2-2026-07-03.csv");
  });
  it("falls back to 'table' when no key", () => {
    const d = new Date("2026-07-03T15:00:00Z");
    expect(exportFileName(undefined, d)).toBe("table-2026-07-03.csv");
  });
  it("always ends in a dated .csv", () => {
    // The e2e export guard asserts this shape; the unit proves the pure logic.
    expect(exportFileName("x", new Date("2026-01-09T00:00:00Z"))).toMatch(
      /-\d{4}-\d{2}-\d{2}\.csv$/
    );
  });
});
