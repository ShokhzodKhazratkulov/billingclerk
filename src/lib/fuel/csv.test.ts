import { describe, expect, it } from "vitest";
import { guessMapping, mapFuelRows, parseCsv, parseImportDate } from "./csv";

describe("fuel CSV reader (RFC-4180 subset)", () => {
  it("handles quotes, embedded commas, escaped quotes, CRLF and a BOM", () => {
    const text = '\uFEFFDate,Unit,"Merchant, Inc",Gallons\r\n09/01/2026,101,"Love""s #12",123.456\r\n\r\n';
    expect(parseCsv(text)).toEqual([["Date", "Unit", "Merchant, Inc", "Gallons"], ["09/01/2026", "101", 'Love"s #12', "123.456"]]);
  });
  it("parses the four date formats and refuses garbage", () => {
    expect(parseImportDate("2026-09-01", "YYYY-MM-DD")).toBe("2026-09-01");
    expect(parseImportDate("9/1/2026", "MM/DD/YYYY")).toBe("2026-09-01");
    expect(parseImportDate("01/09/2026", "DD/MM/YYYY")).toBe("2026-09-01");
    expect(parseImportDate("9/1/26 14:22", "M/D/YY")).toBe("2026-09-01");
    expect(parseImportDate("13/40/2026", "MM/DD/YYYY")).toBeNull();
    expect(parseImportDate("yesterday", "YYYY-MM-DD")).toBeNull();
  });
});

describe("column mapping → ledger rows (C-16: the operator's mapping, not an imagined vendor format)", () => {
  const rows = [
    ["Transaction Date", "Unit #", "Driver", "Merchant Name", "City", "State", "Product", "Gallons", "Total Amount", "Odometer", "Card"],
    ["09/01/2026", "101", "Jane Doe", "Love's", "Amarillo", "tx", "ULSD", "123.456", "$412.87", "120,300", "1234"],
    ["09/02/2026", "101", "", "Pilot", "Tucumcari", "NM", "DEF", "2.5", "12.50", "", ""],
    ["bad", "102", "", "TA", "Oklahoma City", "OK", "Diesel", "-4", "abc", "", ""],
  ];
  it("guesses a mapping from headers and maps rows to thousandths + cents, rejecting bad rows with reasons", () => {
    const mapping = guessMapping(rows[0]!);
    expect(mapping).toMatchObject({ purchasedOn: 0, unitNumber: 1, driverName: 2, vendorName: 3, location: 4, jurisdiction: 5, productType: 6, gallons: 7, total: 8, odometer: 9, cardRef: 10 });
    const out = mapFuelRows(rows, mapping as never, { hasHeader: true, dateFormat: "MM/DD/YYYY", defaultProduct: "Diesel" });
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0]).toMatchObject({ rowNumber: 2, purchasedOn: "2026-09-01", unitNumber: "101", driverName: "Jane Doe", jurisdiction: "TX", productType: "Diesel", gallonsThousandths: 123456, totalCents: 41287, odometer: 120300, cardRef: "1234" });
    expect(out.rows[1]).toMatchObject({ rowNumber: 3, productType: "DEF", gallonsThousandths: 2500, totalCents: 1250, driverName: null, odometer: null });
    expect(out.errors.map((e) => `${e.rowNumber}:${e.field}`)).toEqual(["4:purchasedOn", "4:gallons", "4:total"]);
    expect(out.truncated).toBe(false);
  });
  it("a missing product column uses the default; a missing unit is an error", () => {
    const out = mapFuelRows([["2026-09-01", "", "10", "50.00", "TX"]], { purchasedOn: 0, unitNumber: 1, gallons: 2, total: 3, jurisdiction: 4 }, { hasHeader: false, dateFormat: "YYYY-MM-DD", defaultProduct: "Gasoline" });
    expect(out.rows).toEqual([]);
    expect(out.errors).toEqual([{ rowNumber: 1, field: "unitNumber", message: "Unit number is required" }]);
    const ok = mapFuelRows([["2026-09-01", "7", "10", "50.00", "TX"]], { purchasedOn: 0, unitNumber: 1, gallons: 2, total: 3, jurisdiction: 4 }, { hasHeader: false, dateFormat: "YYYY-MM-DD", defaultProduct: "Gasoline" });
    expect(ok.rows[0]?.productType).toBe("Gasoline");
  });
});
