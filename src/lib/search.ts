import "server-only";

import type { Prisma } from "@prisma/client";

/** The command palette renders every returned row, so keep its visible cap stable. */
export const PER_GROUP = 8;

/** Bound fuzzy-search work before a term becomes a database `contains` filter. */
export const MAX_TERM = 100;

export interface SearchResult {
  loads: Array<{
    id: string;
    loadNumber: string | null;
    customerName: string;
    origin: string;
    destination: string;
    status: string;
  }>;
  customers: Array<{
    id: string;
    name: string;
    mcNumber: string | null;
  }>;
  drivers: Array<{
    id: string;
    name: string;
    unitNumber: string | null;
  }>;
}

export interface LoadSearchResult {
  loads: SearchResult["loads"];
  /** COUNT over the complete matcher result, before the command-palette cap. */
  totalCount: number;
}

export function normalizeSearchTerm(raw: string): string {
  return raw.trim().slice(0, MAX_TERM);
}

export function emptySearchResult(): SearchResult {
  return { loads: [], customers: [], drivers: [] };
}

/**
 * Run only the Load matcher. MCP `find_load` uses this narrower reader so it
 * does not query Customer or Driver rows that are irrelevant to its result.
 */
function loadSearchWhere(
  orgId: string,
  q: string
): Prisma.LoadWhereInput {
  const insensitive = { contains: q, mode: "insensitive" as const };
  return {
    orgId,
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
            orgId,
            voidedAt: null,
            OR: [{ normalizedVin: insensitive }, { rawVin: insensitive }],
          },
        },
      },
      {
        financials: {
          is: { orgId, paymentReference: insensitive },
        },
      },
      {
        order: {
          is: { orgId, voidedAt: null, externalOrderId: insensitive },
        },
      },
      {
        order: {
          is: {
            orgId,
            voidedAt: null,
            financials: {
              is: { orgId, paymentReference: insensitive },
            },
          },
        },
      },
    ],
  };
}

/**
 * Run the complete narrow load matcher while preserving the palette's bounded
 * row page. MCP needs the full COUNT so a model cannot mistake the visible cap
 * for the complete candidate set (R1); both reads share this exact predicate.
 */
export async function searchLoadCandidatesOrg(
  tx: Prisma.TransactionClient,
  orgId: string,
  rawTerm: string
): Promise<LoadSearchResult> {
  const q = normalizeSearchTerm(rawTerm);
  if (!q) return { loads: [], totalCount: 0 };

  const where = loadSearchWhere(orgId, q);
  const [loads, totalCount] = await Promise.all([
    searchLoadPageOrg(tx, where),
    tx.load.count({ where }),
  ]);
  return { loads, totalCount };
}

/** Keep the command-palette API byte-for-byte compatible with its old array. */
export async function searchLoadsOrg(
  tx: Prisma.TransactionClient,
  orgId: string,
  rawTerm: string
): Promise<SearchResult["loads"]> {
  const q = normalizeSearchTerm(rawTerm);
  if (!q) return [];
  return searchLoadPageOrg(tx, loadSearchWhere(orgId, q));
}

function searchLoadPageOrg(
  tx: Prisma.TransactionClient,
  where: Prisma.LoadWhereInput
): Promise<SearchResult["loads"]> {
  return tx.load.findMany({
    where,
    select: {
      id: true,
      loadNumber: true,
      customerName: true,
      origin: true,
      destination: true,
      status: true,
    },
    // Newest first — a recent load is the likelier target than a stale one.
    orderBy: { createdAt: "desc" },
    take: PER_GROUP,
  });
}

/**
 * Run the org-scoped global-search reads through the caller's RLS transaction.
 *
 * Keeping the transaction caller-owned lets the HTTP route retain its existing
 * boundary and lets MCP add its required read audit in the same transaction.
 * Explicit org predicates remain on the root rows and every canonical nested
 * relation as defense in depth on top of RLS.
 */
export async function searchOrg(
  tx: Prisma.TransactionClient,
  orgId: string,
  rawTerm: string
): Promise<SearchResult> {
  const q = normalizeSearchTerm(rawTerm);
  if (!q) return emptySearchResult();

  const insensitive = { contains: q, mode: "insensitive" as const };

  const [loads, customers, driverRows] = await Promise.all([
    searchLoadsOrg(tx, orgId, q),
    tx.customer.findMany({
      where: {
        orgId,
        OR: [{ name: insensitive }, { mcNumber: insensitive }],
      },
      select: { id: true, name: true, mcNumber: true },
      orderBy: { name: "asc" },
      take: PER_GROUP,
    }),
    tx.driver.findMany({
      where: {
        orgId,
        OR: [
          { name: insensitive },
          { phone: insensitive },
          { truck: { unitNumber: insensitive } },
        ],
      },
      select: { id: true, name: true, truck: { select: { unitNumber: true } } },
      orderBy: { name: "asc" },
      take: PER_GROUP,
    }),
  ]);

  // FLT-1 retirement: the wire shape stays a flat `unitNumber` (never
  // `truckNumber`, and never the nested `truck` object) — searchOrg's own
  // consumers (use-search.ts) shouldn't have to know the relation exists.
  const drivers = driverRows.map((d) => ({ id: d.id, name: d.name, unitNumber: d.truck?.unitNumber ?? null }));

  return { loads, customers, drivers };
}
