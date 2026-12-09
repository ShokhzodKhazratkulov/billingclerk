import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

import {
  MAX_TERM,
  PER_GROUP,
  emptySearchResult,
  normalizeSearchTerm,
  searchLoadCandidatesOrg,
  searchLoadsOrg,
  searchOrg,
} from "./search";

function searchTx(results?: {
  loads?: SearchFixture["loads"];
  customers?: SearchFixture["customers"];
  drivers?: SearchFixture["drivers"];
}) {
  const loadFindMany = vi.fn().mockResolvedValue(results?.loads ?? []);
  const loadCount = vi.fn().mockResolvedValue(results?.loads?.length ?? 0);
  const customerFindMany = vi.fn().mockResolvedValue(results?.customers ?? []);
  const driverFindMany = vi.fn().mockResolvedValue(results?.drivers ?? []);
  const tx = {
    load: { findMany: loadFindMany, count: loadCount },
    customer: { findMany: customerFindMany },
    driver: { findMany: driverFindMany },
  } as unknown as Prisma.TransactionClient;

  return { tx, loadFindMany, loadCount, customerFindMany, driverFindMany };
}

interface SearchFixture {
  loads: Array<{
    id: string;
    loadNumber: string | null;
    customerName: string;
    origin: string;
    destination: string;
    status: string;
  }>;
  customers: Array<{ id: string; name: string; mcNumber: string | null }>;
  /** The RAW Prisma row shape (nested truck relation) — driverFindMany's mock
   *  return value. searchOrg flattens this to { id, name, unitNumber } on
   *  its way out (FLT-1 retirement); see the "preserves ranking..." test
   *  below for the flattened SHAPE assertion. */
  drivers: Array<{ id: string; name: string; truck: { unitNumber: string } | null }>;
}

describe("search term normalization", () => {
  it("trims and caps terms without changing the established limit", () => {
    expect(PER_GROUP).toBe(8);
    expect(normalizeSearchTerm(`  ${"x".repeat(MAX_TERM + 20)}  `)).toBe(
      "x".repeat(MAX_TERM)
    );
  });

  it("returns a fresh exact empty-group shape", () => {
    expect(emptySearchResult()).toEqual({ loads: [], customers: [], drivers: [] });
    expect(emptySearchResult()).not.toBe(emptySearchResult());
  });
});

describe("searchOrg", () => {
  it("does not query any table for an empty term", async () => {
    const { tx, loadFindMany, customerFindMany, driverFindMany } = searchTx();

    await expect(searchOrg(tx, "org-a", "   ")).resolves.toEqual({
      loads: [],
      customers: [],
      drivers: [],
    });
    expect(loadFindMany).not.toHaveBeenCalled();
    expect(customerFindMany).not.toHaveBeenCalled();
    expect(driverFindMany).not.toHaveBeenCalled();
  });

  it("exposes the Load matcher without querying Customer or Driver rows", async () => {
    const fixture: SearchFixture["loads"] = [
      {
        id: "load-1",
        loadNumber: "BC-100",
        customerName: "Acme",
        origin: "Dallas",
        destination: "Austin",
        status: "InTransit",
      },
    ];
    const { tx, loadFindMany, customerFindMany, driverFindMany } = searchTx({
      loads: fixture,
    });

    await expect(searchLoadsOrg(tx, "org-a", "BC-100")).resolves.toEqual(fixture);
    expect(loadFindMany).toHaveBeenCalledOnce();
    expect(customerFindMany).not.toHaveBeenCalled();
    expect(driverFindMany).not.toHaveBeenCalled();
  });

  it("returns the full matcher count independently of the visible page", async () => {
    const { tx, loadFindMany, loadCount } = searchTx({ loads: [] });
    loadCount.mockResolvedValue(14);

    await expect(
      searchLoadCandidatesOrg(tx, "org-a", "BC-100")
    ).resolves.toEqual({ loads: [], totalCount: 14 });
    expect(loadCount).toHaveBeenCalledOnce();
    expect(loadCount.mock.calls[0][0].where).toEqual(
      loadFindMany.mock.calls[0][0].where
    );
  });

  it("starts all three global-search groups concurrently", async () => {
    let releaseLoads!: (rows: SearchFixture["loads"]) => void;
    let releaseCustomers!: (rows: SearchFixture["customers"]) => void;
    let releaseDrivers!: (rows: SearchFixture["drivers"]) => void;
    const loadFindMany = vi.fn(
      () => new Promise<SearchFixture["loads"]>((resolve) => { releaseLoads = resolve; })
    );
    const customerFindMany = vi.fn(
      () => new Promise<SearchFixture["customers"]>((resolve) => { releaseCustomers = resolve; })
    );
    const driverFindMany = vi.fn(
      () => new Promise<SearchFixture["drivers"]>((resolve) => { releaseDrivers = resolve; })
    );
    const tx = {
      load: { findMany: loadFindMany, count: vi.fn().mockResolvedValue(0) },
      customer: { findMany: customerFindMany },
      driver: { findMany: driverFindMany },
    } as unknown as Prisma.TransactionClient;

    const pending = searchOrg(tx, "org-a", "needle");

    expect(loadFindMany).toHaveBeenCalledOnce();
    expect(customerFindMany).toHaveBeenCalledOnce();
    expect(driverFindMany).toHaveBeenCalledOnce();

    releaseLoads([]);
    releaseCustomers([]);
    releaseDrivers([]);
    await expect(pending).resolves.toEqual({ loads: [], customers: [], drivers: [] });
  });

  it("preserves ranking, cap, selects, and output while adding tenant-scoped aliases", async () => {
    const fixture: SearchFixture = {
      loads: [
        {
          id: "load-1",
          loadNumber: "BC-100",
          customerName: "Acme",
          origin: "Dallas",
          destination: "Austin",
          status: "InTransit",
        },
      ],
      customers: [{ id: "customer-1", name: "Acme", mcNumber: "123" }],
      drivers: [{ id: "driver-1", name: "Dana", truck: { unitNumber: "T-4" } }],
    };
    const { tx, loadFindMany, customerFindMany, driverFindMany } = searchTx(fixture);
    const insensitive = { contains: "needle", mode: "insensitive" };

    // searchOrg FLATTENS the driver rows (FLT-1 retirement: the wire shape is
    // { id, name, unitNumber }, never the nested `truck` relation nor the
    // retired `truckNumber` mirror) — loads/customers pass through verbatim.
    await expect(searchOrg(tx, "org-a", "  needle  ")).resolves.toEqual({
      ...fixture,
      drivers: [{ id: "driver-1", name: "Dana", unitNumber: "T-4" }],
    });

    expect(loadFindMany).toHaveBeenCalledWith({
      where: {
        orgId: "org-a",
        OR: [
          { loadNumber: insensitive },
          { customerName: insensitive },
          { origin: insensitive },
          { destination: insensitive },
          { vin: insensitive },
          { orderId: insensitive },
          {
            assignedVehicles: {
              some: {
                orgId: "org-a",
                voidedAt: null,
                OR: [
                  { normalizedVin: insensitive },
                  { rawVin: insensitive },
                ],
              },
            },
          },
          {
            financials: {
              is: { orgId: "org-a", paymentReference: insensitive },
            },
          },
          {
            order: {
              is: {
                orgId: "org-a",
                voidedAt: null,
                externalOrderId: insensitive,
              },
            },
          },
          {
            order: {
              is: {
                orgId: "org-a",
                voidedAt: null,
                financials: {
                  is: { orgId: "org-a", paymentReference: insensitive },
                },
              },
            },
          },
        ],
      },
      select: {
        id: true,
        loadNumber: true,
        customerName: true,
        origin: true,
        destination: true,
        status: true,
      },
      orderBy: { createdAt: "desc" },
      take: 8,
    });
    expect(customerFindMany).toHaveBeenCalledWith({
      where: {
        orgId: "org-a",
        OR: [{ name: insensitive }, { mcNumber: insensitive }],
      },
      select: { id: true, name: true, mcNumber: true },
      orderBy: { name: "asc" },
      take: 8,
    });
    expect(driverFindMany).toHaveBeenCalledWith({
      where: {
        orgId: "org-a",
        OR: [
          { name: insensitive },
          { phone: insensitive },
          { truck: { unitNumber: insensitive } },
        ],
      },
      select: { id: true, name: true, truck: { select: { unitNumber: true } } },
      orderBy: { name: "asc" },
      take: 8,
    });
  });
});
