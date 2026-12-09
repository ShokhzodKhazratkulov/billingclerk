import { describe, expect, it } from "vitest";
import { verificationFactsFromRow, type VerificationLoadRow } from "./load-facts";

function document(id: string, gross: number) {
  return {
    id,
    filename: `${id}.pdf`,
    kind: "ratecon",
    parsedGrossCents: gross,
    parsedData: { vin: "1HGCM82633A004352" },
    verification: { grossConfirmed: true },
    createdAt: new Date("2026-08-18T12:00:00Z"),
  };
}

function splitRow(loadId = "load-1"): VerificationLoadRow {
  return {
    id: loadId,
    loadNumber: "ORDER-42",
    customerName: "Acme",
    status: "Delivered",
    createdAt: new Date("2026-08-18T10:00:00Z"),
    vin: "1HGCM82633A004352",
    origin: "Dallas, TX",
    destination: "Phoenix, AZ",
    financials: {
      grossRate: loadId === "load-1" ? 60_000 : 40_000,
      invoiceStatus: "Pending",
      invoiceNumber: null,
    },
    documents: loadId === "load-1" ? [document("rate", 100_000)] : [],
    order: {
      id: "order-1",
      financials: { grossRate: 100_000, invoiceStatus: "Pending", invoiceNumber: null },
      vehicles: [
        { rawVin: "1HGCM82633A004352" },
        { rawVin: "5NPE24AF1FH123456" },
      ],
      loads: [
        {
          id: "load-1",
          splitSequence: 1,
          status: "Delivered",
          documents: [document("rate", 100_000)],
        },
        {
          id: "load-2",
          splitSequence: 2,
          status: "Delivered",
          documents: [],
        },
      ],
    },
  };
}

describe("verificationFactsFromRow — order/split accounting boundary", () => {
  it("uses canonical order money and shares the source document across split loads", () => {
    const primary = verificationFactsFromRow(splitRow("load-1"), []);
    const sibling = verificationFactsFromRow(splitRow("load-2"), []);

    expect(primary.currentGrossCents).toBe(100_000);
    expect(sibling.currentGrossCents).toBe(100_000);
    expect(primary.invoiceNumber).toBeNull();
    expect(primary.documents.map((item) => item.id)).toEqual(["rate"]);
    expect(sibling.documents.map((item) => item.id)).toEqual(["rate"]);
    expect(primary.isPrimaryOrderLoad).toBe(true);
    expect(sibling.isPrimaryOrderLoad).toBe(false);
  });

  it("waits for every split leg before calling an order delivered", () => {
    const row = splitRow();
    if (!row.order) throw new Error("test fixture lost its order");
    row.order = {
      ...row.order,
      loads: row.order.loads.map((load) =>
        load.id === "load-2" ? { ...load, status: "InTransit" } : load
      ),
    };
    expect(verificationFactsFromRow(row, []).loadStatus).toBe("Pending");
  });

  it("throws instead of manufacturing $0 when no commercial gross exists", () => {
    const row = splitRow();
    row.financials = null;
    if (!row.order) throw new Error("test fixture lost its order");
    row.order.financials = null;
    expect(() => verificationFactsFromRow(row, [])).toThrow(/no integer commercial gross/);
  });
});
