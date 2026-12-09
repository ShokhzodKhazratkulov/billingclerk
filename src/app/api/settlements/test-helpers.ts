import { vi } from "vitest";
import { NextRequest } from "next/server";

// Shared fixtures for the settlements PATCH route test split
// (route.test.ts + route.finalize-guards.test.ts). No ".test." in this
// filename so vitest's `src/**/*.test.ts` include glob does not pick it up
// as its own suite. vi.mock calls are hoisted PER TEST FILE, so each split
// test file still declares its own vi.mock block — this module only holds
// the plain (non-mock) fixtures.

export const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };

export function patch(body: unknown) {
  return new NextRequest("http://x/api/settlements", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

/**
 * Build a fake TransactionClient for a settlement whose CURRENT status is `from`
 * and NO load/plan lines (the simplest finalize path — the email hook doesn't
 * depend on load claiming). findFirst returns `current` first, then the post-patch
 * `row` on subsequent calls (the route re-reads the row after updateMany).
 */
export function txFor(
  from: "Draft" | "Finalized" | "Paid",
  to: string,
  baseOverrides: Record<string, unknown> = {}
) {
  let findCalls = 0;
  const { proposalLoads = [], ...settlementOverrides } = baseOverrides as {
    proposalLoads?: unknown[];
    [key: string]: unknown;
  };
  const base = {
    id: "stmt1",
    orgId: "org1",
    driverId: "drv1",
    status: from,
    periodStart: new Date("2026-06-29T00:00:00Z"),
    periodEnd: new Date("2026-07-05T23:59:59Z"),
    lines: [] as unknown[],
    version: 0,
    proposalSchemaVersion: 1,
    codPolicySnapshot: null,
    driver: { name: "Pat" },
    ...settlementOverrides,
  };
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "stmt1" }]),
    settlement: {
      findFirst: vi.fn().mockImplementation((args: {
        where?: { id?: unknown };
        select?: { driverId?: boolean };
      }) => {
        if (args.where?.id && typeof args.where.id === "object" && "not" in args.where.id) {
          return Promise.resolve(null);
        }
        // PATCH first discovers the driver without taking a Settlement lock,
        // then re-reads the full row after Driver → Settlement locks. Discovery
        // must not consume the fake's pre/post mutation snapshot counter.
        if (args.select?.driverId) return Promise.resolve({ driverId: base.driverId });
        findCalls += 1;
        // First read = current (pre-patch); later reads = row (post-patch status).
        return Promise.resolve(findCalls === 1 ? { ...base } : { ...base, status: to });
      }),
      count: vi.fn().mockResolvedValue(0),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    load: {
      findMany: vi.fn().mockImplementation((args: { select?: { compensation?: unknown } }) =>
        Promise.resolve(args.select?.compensation ? proposalLoads : [])
      ),
      updateMany: vi.fn().mockResolvedValue({ count: proposalLoads.length }),
    },
    trip: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    deductionPlan: {
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
    },
    driver: {
      findFirst: vi.fn().mockResolvedValue({ codSettlementPolicy: null }),
    },
    orgConfig: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
  };
}
