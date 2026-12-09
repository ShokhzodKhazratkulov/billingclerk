import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = { financials: { findFirst: vi.fn() } };
  return {
    tx,
    withOrg: vi.fn(async (_orgId: string, fn: (client: { financials: { findFirst: ReturnType<typeof vi.fn> } }) => unknown) => fn(tx)),
    organizationFindUnique: vi.fn(),
    approvedInvoiceAccessorials: vi.fn(async () => []),
    readFactorStampDataUri: vi.fn(async () => "data:image/png;base64,c3RhbXA="),
  };
});

vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/db", () => ({
  default: { organization: { findUnique: mocks.organizationFindUnique } },
}));
vi.mock("@/lib/revenue/accessorials", () => ({
  approvedInvoiceAccessorials: mocks.approvedInvoiceAccessorials,
}));
vi.mock("@/lib/factoring/stamp", () => ({
  readFactorStampDataUri: mocks.readFactorStampDataUri,
}));

import { readInvoiceForLoad } from "@/lib/invoice-read";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.organizationFindUnique.mockResolvedValue({
    name: "Carrier LLC",
    address: null,
    phone: null,
    usDot: null,
    mcNumber: null,
    remitTo: "Carrier remit address",
    logoKey: null,
  });
  mocks.tx.financials.findFirst.mockResolvedValue({
    id: "fin_1",
    loadId: "load_1",
    grossRate: 125_000,
    invoiceAccessorialCents: 0,
    invoiceNumber: "INV-1",
    invoiceStatus: "Invoiced",
    invoicedAt: new Date("2026-09-01T00:00:00.000Z"),
    dueDate: new Date("2026-10-01T00:00:00.000Z"),
    assignedFactorId: "factor_db",
    assignedFactor: {
      id: "factor_db",
      name: "DB Factor",
      contactEmail: "ap@db-factor.example",
      contactPhone: null,
      remitToAddress: "DB remit address",
      noaStampFileKey: "documents/factors/org_1/2026/09/x-noa-stamp.png",
    },
    load: {
      id: "load_1",
      origin: "Dallas, TX",
      destination: "Austin, TX",
      loadNumber: "L-1",
      vehicleInfo: null,
      pickupDate: null,
      deliveryDate: new Date("2026-09-01T00:00:00.000Z"),
      createdAt: new Date("2026-08-31T00:00:00.000Z"),
      customerName: "Broker",
      customer: {
        name: "Broker",
        address: null,
        email: "broker@example.com",
        emailSource: "manual",
      },
      order: null,
    },
  });
});

describe("readInvoiceForLoad factor assignment", () => {
  it("derives the factor and bounded stamp content from the server-side Financials relation", async () => {
    const result = await readInvoiceForLoad("org_1", "load_1");
    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("expected invoice");
    expect(mocks.tx.financials.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { loadId: "load_1", orgId: "org_1" },
        include: expect.objectContaining({ assignedFactor: true }),
      }),
    );
    expect(mocks.readFactorStampDataUri).toHaveBeenCalledWith(
      "org_1",
      "documents/factors/org_1/2026/09/x-noa-stamp.png",
    );
    expect(result.vm.factorAssignment).toEqual({
      name: "DB Factor",
      contactEmail: "ap@db-factor.example",
      contactPhone: null,
      remitToAddress: "DB remit address",
      noaStampDataUri: "data:image/png;base64,c3RhbXA=",
    });
    expect(JSON.stringify(result.vm)).not.toContain("noaStampFileKey");
    expect(JSON.stringify(result.vm)).not.toContain("documents/factors/");
  });
});
