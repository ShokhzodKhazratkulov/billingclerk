/**
 * The BofA online-banking CSV reader the 2026-09-10 billing audit used for Aug 3 – Sep 9 bank
 * coverage (scripts/audit/bank-csv.ts). Shapes are the REAL export's (stmt (1).csv): a summary
 * block, then Date,Description,Amount,Running Bal. rows with UNESCAPED quotes inside Zelle memos.
 */
import { describe, expect, it } from "vitest";
import { dedupeBoundary, parseBofaTransactionCsv, splitTransactionRow, toSignedCents } from "../../scripts/audit/bank-csv";

const HEAD = [
  "Description,,Summary Amt.",
  'Beginning balance as of 07/31/2026,,"1,992.64"',
  'Total credits,,"2,200.00"',
  'Total debits,,"-600.00"',
  'Ending balance as of 09/10/2026,,"3,592.64"',
  "",
  "Date,Description,Amount,Running Bal.",
  '07/31/2026,Beginning balance as of 07/31/2026,,"1,992.64"',
];
const ROWS = [
  '07/31/2026,"MANHEIM US DES:EDI PYMNTS ID:63000134 INDN:JKX LOGISTICS LLC CO ID:3581936036 CCD","1,600.00","3,592.64"',
  '08/12/2026,"Zelle payment to A KEZEVADZE for "Trailer service, new brakes, bearing"; Conf# jc7e7saah","-600.00","2,992.64"',
  '08/13/2026,"CRESTLINE DES:EPAYMGR ID:CL60555 INDN:JKXLOGISTICSLLC CO ID:2271438112 CCD","600.00","3,592.64"',
];

describe("parseBofaTransactionCsv", () => {
  it("reads credits, keeps an unescaped-quote memo in its row, foots and re-derives the balance", () => {
    const p = parseBofaTransactionCsv([...HEAD, ...ROWS].join("\n"), "stmt.csv");
    expect(p.credits.map((c) => [c.date, c.amountCents, c.payerLabel, c.ref])).toEqual([
      ["2026-07-31", 160000, "MANHEIM US", "63000134"],
      ["2026-08-13", 60000, "CRESTLINE", "CL60555"],
    ]);
    expect(p.creditSum).toBe(p.statedCredits);
    expect(p.debitSum).toBe(-60000);
    expect(p.derivedEnding).toBe(p.ending);
  });

  it("refuses a file whose running balance does not re-derive (a row missing or doubled)", () => {
    const broken = [...HEAD, ROWS[0], ROWS[2]].join("\n"); // the Zelle debit row removed
    expect(() => parseBofaTransactionCsv(broken, "stmt.csv")).toThrow(/running balance re-derives/);
  });

  it("refuses a file with no summary block", () => {
    expect(() => parseBofaTransactionCsv(["Date,Description,Amount,Running Bal.", ROWS[0]].join("\n"), "x")).toThrow(/summary block/);
  });
});

describe("splitTransactionRow / toSignedCents", () => {
  it("anchors on the last two money fields, so quotes inside the memo cannot shift a column", () => {
    const [date, desc, amount, bal] = splitTransactionRow(ROWS[1], 2);
    expect([date, amount, bal]).toEqual(["08/12/2026", "-600.00", "2,992.64"]);
    expect(desc).toContain('"Trailer service, new brakes, bearing"');
  });

  it("converts through money.ts and throws on a non-money token", () => {
    expect(toSignedCents("1,600.00")).toBe(160000);
    expect(toSignedCents("-600.00")).toBe(-60000);
    expect(toSignedCents("0.00")).toBe(0);
    expect(() => toSignedCents("1,600")).toThrow();
  });
});

describe("dedupeBoundary", () => {
  const credit = (date: string, cents: number, description: string) => ({ date, amountCents: cents, description, payerLabel: null, ref: null, page: 1, rawRow: "", statement: "x" });

  it("drops the boundary-day credits the prior statement already carries — including a differently worded refund — and nothing else", () => {
    const csv = [credit("2026-07-31", 160000, "MANHEIM US DES:EDI PYMNTS ID:63000134"), credit("2026-07-31", 5298, "Walmart.com 07/31 REFUND Bentonville AR DEBIT CARD *8402"), credit("2026-08-03", 160000, "MANHEIM US DES:EDI PYMNTS ID:63001468")];
    const pdf = [credit("2026-07-31", 160000, "MANHEIM US DES:EDI PYMNTS ID:63000134 INDN:JKX"), credit("2026-07-31", 5298, "Walmart.com 07/31 #000275489 REFUND Walmart.com")];
    const r = dedupeBoundary(csv, pdf);
    expect(r.dropped.map((d) => d.amountCents)).toEqual([160000, 5298]);
    expect(r.kept.map((d) => d.date)).toEqual(["2026-08-03"]);
  });

  it("never drops two genuine same-key credits for one prior row", () => {
    const twice = [credit("2026-07-31", 55000, "Dealer Direct Tr DES:44562"), credit("2026-07-31", 55000, "Dealer Direct Tr DES:44562")];
    expect(dedupeBoundary(twice, [credit("2026-07-31", 55000, "Dealer Direct Tr DES:44562")]).kept).toHaveLength(1);
  });
});
