import { describe, expect, it } from "vitest";
import { buildCsv, type ExportColumn } from "./csv-export";

interface Row {
  filename: string;
  status: string;
  attempts: number;
  grossCents: number;
}

const ROWS: Row[] = [
  { filename: "ratecon-alpha.pdf", status: "Failed", attempts: 3, grossCents: 125050 },
  { filename: "bol, beta.pdf", status: "Done", attempts: 1, grossCents: 98000 },
];

function getRawValue(row: Row, columnId: string): unknown {
  return (row as unknown as Record<string, unknown>)[columnId];
}

describe("buildCsv — identical output for identical input (parity item 7)", () => {
  it("string headers + raw accessor values when no meta.export hook is present (jobs-shaped columns)", () => {
    const columns: ExportColumn<Row>[] = [
      { id: "filename", header: "File" },
      { id: "status", header: "Status" },
      { id: "attempts", header: "Attempts" },
    ];
    const csv = buildCsv(ROWS, columns, getRawValue);
    // "ratecon-alpha.pdf" has no comma/quote/newline, so csvEscape leaves it
    // bare; "bol, beta.pdf" DOES contain a comma, so it gets RFC-4180 quoted.
    expect(csv).toBe(
      [
        "File,Status,Attempts",
        "ratecon-alpha.pdf,Failed,3",
        '"bol, beta.pdf",Done,1',
      ].join("\n")
    );
  });

  it("honors meta.export as a cents→dollars hook — money columns never export raw cents", () => {
    const columns: ExportColumn<Row>[] = [
      { id: "filename", header: "File" },
      { id: "grossCents", header: "Gross", meta: { export: (row) => (row.grossCents / 100).toFixed(2) } },
    ];
    const csv = buildCsv(ROWS, columns, getRawValue);
    expect(csv).toBe(["File,Gross", "ratecon-alpha.pdf,1250.50", '"bol, beta.pdf",980.00'].join("\n"));
  });

  it("falls back to meta.label when header is not a plain string (function header)", () => {
    const columns: ExportColumn<Row>[] = [
      { id: "status", header: () => "computed-not-a-string", meta: { label: "Status label" } },
    ];
    const csv = buildCsv(ROWS, columns, getRawValue);
    expect(csv.split("\n")[0]).toBe("Status label");
  });

  it("falls back to the column id when neither a string header nor meta.label exist", () => {
    const columns: ExportColumn<Row>[] = [{ id: "status", header: () => "x" }];
    const csv = buildCsv(ROWS, columns, getRawValue);
    expect(csv.split("\n")[0]).toBe("status");
  });

  it("null/undefined raw values export as an empty cell, not the string 'null'", () => {
    const rows = [{ filename: "a.pdf", status: "Done", attempts: 0, grossCents: 0, extra: null }];
    const columns: ExportColumn<typeof rows[number]>[] = [{ id: "extra", header: "Extra" }];
    const csv = buildCsv(rows, columns, (row, id) => (row as Record<string, unknown>)[id]);
    expect(csv).toBe("Extra\n");
  });

  it("ONLY visible columns are included — caller filters before calling buildCsv", () => {
    const columns: ExportColumn<Row>[] = [{ id: "filename", header: "File" }];
    const csv = buildCsv(ROWS, columns, getRawValue);
    expect(csv.split("\n")[0]).toBe("File");
    expect(csv).not.toContain("Failed");
  });

  it("formula-injection guard still applies (reuses @/lib/table-export's csvEscape)", () => {
    const rows = [{ filename: "=HYPERLINK(evil.com)", status: "Done", attempts: 0, grossCents: 0 }];
    const columns: ExportColumn<Row>[] = [{ id: "filename", header: "File" }];
    const csv = buildCsv(rows, columns, getRawValue);
    expect(csv.split("\n")[1]).toBe("'=HYPERLINK(evil.com)");
  });

  it("zero rows still emits just the header line", () => {
    const columns: ExportColumn<Row>[] = [{ id: "filename", header: "File" }];
    expect(buildCsv([], columns, getRawValue)).toBe("File");
  });
});
