import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireTma = vi.fn();
const withOrg = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/require-tma", () => ({ requireTma: (...a: unknown[]) => requireTma(...a) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (...a: unknown[]) => withOrg(...a) }));
vi.mock("@/lib/observe", () => ({ captureError: (...a: unknown[]) => captureError(...a) }));

import { GET } from "./route";

const DRIVER_CTX = { orgId: "org_1", role: "driver", driverId: "driver_1", telegramId: "1" };
const OWNER_CTX = { orgId: "org_1", role: "owner", driverId: null, telegramId: "2" };

function request(url: string): never {
  return { url } as never;
}

function txForLoads(
  loads: Array<{
    id: string;
    status: string;
    pickupDate: Date | null;
    inspection?: { status: string; pickupSignedAt: Date | null; deliverySignedAt: Date | null };
  }>,
  inspections: Array<{ loadId: string; status: string; pickupSignedAt: Date | null; deliverySignedAt: Date | null }> = [],
  financials: Array<{ loadId: string; driverPay: number; grossRate: number }> = []
) {
  return {
    load: {
      findMany: vi.fn().mockResolvedValue(loads),
    },
    loadInspection: {
      findMany: vi.fn().mockResolvedValue(inspections),
    },
    financials: {
      findMany: vi.fn().mockResolvedValue(financials),
    },
  } as const;
}

afterEach(() => {
  vi.clearAllMocks();
});

beforeEach(() => {
  requireTma.mockResolvedValue(DRIVER_CTX);
});

describe("GET /api/tma/loads", () => {
  it("passes through TMA auth failures", async () => {
    requireTma.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));

    const res = await GET(request("https://app.test/api/tma/loads"));
    expect(res.status).toBe(401);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("scopes driver queries by driverId and keeps owner queries org-scoped", async () => {
    const txDriver = txForLoads([]);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(txDriver));
    await GET(request("https://app.test/api/tma/loads"));
    expect((txDriver.load.findMany as ReturnType<typeof vi.fn>).mock.calls[0][0]).toEqual(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org_1",
          driverId: "driver_1",
          tripLoads: { none: { removedAt: null } },
          OR: expect.arrayContaining([
            expect.objectContaining({ status: { in: ["Pending", "InTransit"] } }),
            expect.objectContaining({ status: "Delivered", deliveryDate: { gte: expect.any(Date) } }),
          ]),
        }),
      })
    );

    requireTma.mockResolvedValue(OWNER_CTX);
    const txOwner = txForLoads([]);
    withOrg.mockImplementationOnce((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(txOwner));
    await GET(request("https://app.test/api/tma/loads"));

    expect((txOwner.load.findMany as ReturnType<typeof vi.fn>).mock.calls[0][0]).toEqual(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org_1",
          tripLoads: { none: { removedAt: null } },
          OR: expect.arrayContaining([
            expect.objectContaining({ status: { in: ["Pending", "InTransit"] } }),
            expect.objectContaining({ status: "Delivered", deliveryDate: { gte: expect.any(Date) } }),
          ]),
        }),
      })
    );
    expect((txOwner.load.findMany as ReturnType<typeof vi.fn>).mock.calls[0][0]?.where).not.toMatchObject({
      driverId: "driver_1",
    });
  });

  it("returns delayReason fields and the active non-void inspection snapshot per-load", async () => {
    requireTma.mockResolvedValue(DRIVER_CTX);
    const rows = [
      {
        id: "load_1",
        loadNumber: "100",
        status: "Pending",
        origin: "Atlanta",
        destination: "Miami",
        pickupDate: null,
        deliveryDate: null,
        promisedDeliveryDate: null,
        vehicleInfo: null,
        vehicleColor: null,
        vehicleType: null,
        vin: null,
        delayReason: "Flat tire",
      },
      {
        id: "load_2",
        loadNumber: null,
        status: "InTransit",
        origin: "Dallas",
        destination: "LA",
        pickupDate: new Date("2026-06-01T00:00:00.000Z"),
        deliveryDate: null,
        promisedDeliveryDate: null,
        vehicleInfo: null,
        vehicleColor: null,
        vehicleType: null,
        vin: null,
        delayReason: null,
      },
    ];
    const tx = txForLoads(
      rows,
      [
        { loadId: "load_1", status: "Draft", pickupSignedAt: new Date("2026-06-01T08:00:00.000Z"), deliverySignedAt: null },
      ]
    );
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));
    const res = await GET(request("https://app.test/api/tma/loads"));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { loads: Array<{ id: string; delayReason: string | null; inspection: unknown }> };
    expect(body.loads).toHaveLength(2);
    expect(body.loads.find((item) => item.id === "load_1")?.delayReason).toBe("Flat tire");
    expect(body.loads.find((item) => item.id === "load_2")?.inspection).toBeNull();
    expect(body.loads.find((item) => item.id === "load_1")?.inspection).toMatchObject({
      status: "Draft",
      pickupSignedAt: expect.any(String),
      deliverySignedAt: null,
    });
  });

  it("returns loads in InTransit → Pending → Delivered precedence, with pending null pickupDate last", async () => {
    const rows = [
      {
        id: "oldPending",
        loadNumber: "P2",
        status: "Pending",
        origin: "X",
        destination: "Y",
        pickupDate: new Date("2026-06-10T00:00:00.000Z"),
        deliveryDate: null,
        promisedDeliveryDate: null,
        vehicleInfo: null,
        vehicleColor: null,
        vehicleType: null,
        vin: null,
        delayReason: null,
      },
      {
        id: "newPending",
        loadNumber: "P1",
        status: "Pending",
        origin: "X",
        destination: "Y",
        pickupDate: null,
        deliveryDate: null,
        promisedDeliveryDate: null,
        vehicleInfo: null,
        vehicleColor: null,
        vehicleType: null,
        vin: null,
        delayReason: null,
      },
      {
        id: "transit",
        loadNumber: "T1",
        status: "InTransit",
        origin: "X",
        destination: "Y",
        pickupDate: new Date("2026-06-05T00:00:00.000Z"),
        deliveryDate: null,
        promisedDeliveryDate: null,
        vehicleInfo: null,
        vehicleColor: null,
        vehicleType: null,
        vin: null,
        delayReason: null,
      },
      {
        id: "delivered",
        loadNumber: "D1",
        status: "Delivered",
        origin: "X",
        destination: "Y",
        pickupDate: new Date("2026-05-20T00:00:00.000Z"),
        deliveryDate: new Date("2026-05-22T00:00:00.000Z"),
        promisedDeliveryDate: null,
        vehicleInfo: null,
        vehicleColor: null,
        vehicleType: null,
        vin: null,
        delayReason: null,
      },
    ];

    const tx = txForLoads(rows);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    const res = await GET(request("https://app.test/api/tma/loads"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { loads: { id: string }[] };
    expect(body.loads.map((r) => r.id)).toEqual(["transit", "oldPending", "newPending", "delivered"]);
  });

  it("never exposes inspection data for unrelated rows when no inspection exists", async () => {
    const rows = [
      {
        id: "only",
        loadNumber: "100",
        status: "InTransit",
        origin: "X",
        destination: "Y",
        pickupDate: new Date("2026-06-01T00:00:00.000Z"),
        deliveryDate: null,
        promisedDeliveryDate: null,
        vehicleInfo: null,
        vehicleColor: null,
        vehicleType: null,
        vin: null,
        delayReason: null,
      },
    ];
    const tx = txForLoads(rows, []);
    withOrg.mockImplementation((_org: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    const res = await GET(request("https://app.test/api/tma/loads"));
    expect(res.status).toBe(200);
    expect((await res.json()) as { loads: { inspection: null }[] }).toMatchObject({
      loads: [{ inspection: null }],
    });
  });

  describe("driver pay and COD", () => {
    function moneyRow(over: Record<string, unknown> = {}) {
      return {
        id: "l1",
        loadNumber: "BC-1",
        status: "InTransit",
        origin: "A",
        destination: "B",
        pickupDate: null,
        deliveryDate: null,
        promisedDeliveryDate: null,
        vehicleInfo: null,
        vehicleColor: null,
        vehicleType: null,
        vin: null,
        delayReason: null,
        paymentMethod: "BILL",
        ...over,
      };
    }

    async function readLoads() {
      const res = await GET(request("https://app.test/api/tma/loads"));
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        loads: Array<{
          driverPayCents: number | null;
          codAmountCents: number | null;
          isCod: boolean;
        }>;
      };
      return body.loads[0];
    }

    it("returns driver pay as integer cents", async () => {
      const tx = txForLoads([moneyRow()], [], [
        { loadId: "l1", driverPay: 84_000, grossRate: 120_000 },
      ]);
      withOrg.mockImplementation((_o: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

      expect(await readLoads()).toMatchObject({ driverPayCents: 84_000 });
    });

    it("reports UNKNOWN pay as null, never as zero", async () => {
      // A stored 0 would tell the driver they are working for free (C-5:
      // never coerce an absent amount to zero).
      const tx = txForLoads([moneyRow()], [], []);
      withOrg.mockImplementation((_o: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

      expect(await readLoads()).toMatchObject({ driverPayCents: null });
    });

    it("exposes COD cash as the customer gross on a COD load", async () => {
      // The driver collects the CUSTOMER's gross at delivery, not their own cut.
      const tx = txForLoads([moneyRow({ paymentMethod: "COD" })], [], [
        { loadId: "l1", driverPay: 84_000, grossRate: 120_000 },
      ]);
      withOrg.mockImplementation((_o: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

      expect(await readLoads()).toMatchObject({
        isCod: true,
        codAmountCents: 120_000,
        driverPayCents: 84_000,
      });
    });

    it("never returns a COD amount for a billed load", async () => {
      const tx = txForLoads([moneyRow({ paymentMethod: "BILL" })], [], [
        { loadId: "l1", driverPay: 84_000, grossRate: 120_000 },
      ]);
      withOrg.mockImplementation((_o: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

      expect(await readLoads()).toMatchObject({ isCod: false, codAmountCents: null });
    });

    it("reads COD from paymentMethod, not the free-text paymentTerms", async () => {
      // paymentTerms carries the source document's wording and is NOT updated
      // when an operator flips BILL<->COD on an existing load. Reading it would
      // let the driver's badge disagree with the authoritative column — the
      // same defect the dispatch week card documents.
      const tx = txForLoads(
        [moneyRow({ paymentMethod: "BILL", paymentTerms: "COD" })],
        [],
        [{ loadId: "l1", driverPay: 1, grossRate: 2 }]
      );
      withOrg.mockImplementation((_o: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx));

      expect(await readLoads()).toMatchObject({ isCod: false, codAmountCents: null });
    });
  });
});
