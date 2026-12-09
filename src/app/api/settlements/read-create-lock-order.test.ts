import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * RUNTIME ORDER PIN for settlement creation (DEFECT_LOG C-57).
 *
 * The repo-wide source scan in `src/lib/trips/lock-order.test.ts` reads the
 * FIRST gate index against the FIRST row-lock index per file; it cannot tell
 * which function each one is in. This executes the path instead: the real
 * `takeTripFeatureLock` runs against an instrumented transaction and the
 * acquisition sequence is asserted end to end.
 *
 * Canonical order here is `trip-feature:<org>` -> Driver row -> Organization
 * row; the driver row lock shares its prefix with the settlement lifecycle
 * writers (see `settlement-lock-order.db.test.ts`).
 */
const session = { orgId: "org-1", role: "admin", email: "admin@tenant.com", userId: "u1" };

vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: vi.fn(async () => {}) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

let currentTx: unknown;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { createSettlement } from "./read-create";

function rowLockLabel(sql: string): string | null {
  if (!/FOR UPDATE/.test(sql)) return null;
  if (/FROM "Driver"/.test(sql)) return "row:Driver";
  if (/FROM "Organization"/.test(sql)) return "row:Organization";
  return "row:unknown";
}

function instrumentedTx() {
  const sequence: string[] = [];
  return {
    sequence,
    $executeRaw: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      if (/pg_advisory_xact_lock/.test(strings.join("?"))) {
        sequence.push(`advisory:${String(values[0])}`);
      }
      return Promise.resolve(1);
    }),
    $queryRaw: vi.fn((strings: TemplateStringsArray) => {
      const label = rowLockLabel(strings.join("?"));
      if (label) sequence.push(label);
      return Promise.resolve([{ id: "driver-1" }]);
    }),
    driver: {
      findFirst: vi.fn().mockResolvedValue({
        id: "driver-1",
        name: "Driver One",
        codSettlementPolicy: null,
      }),
    },
    orgConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    settlement: { findFirst: vi.fn().mockResolvedValue(null) },
  };
}

function post(body: unknown) {
  return new NextRequest("http://x/api/settlements", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => vi.clearAllMocks());

describe("settlement creation lock order", () => {
  it("takes the Trip feature lock before the Driver and Organization row locks", async () => {
    const tx = instrumentedTx();
    currentTx = tx;

    // No `expectedEligibilityBasis`: the request is refused immediately AFTER
    // the three locks, so the assertion sees the full lock prefix without
    // driving the whole assembly.
    const response = await createSettlement(
      post({ driverId: "driver-1", periodStart: "2026-08-01", periodEnd: "2026-08-07" })
    );

    expect(response.status).toBe(409);
    expect(tx.sequence).toEqual([
      "advisory:trip-feature:org-1",
      "row:Driver",
      "row:Organization",
    ]);
  });

  it("takes no lock at all on the non-persisting preview path", async () => {
    const tx = instrumentedTx();
    currentTx = tx;

    // Preview never persists, so it must not hold the org-wide feature lock
    // (or any row lock) while it assembles — a long read under the coarsest
    // lock in the system would stall every Trip write in the tenant.
    await createSettlement(
      post({
        driverId: "driver-1",
        periodStart: "2026-08-01",
        periodEnd: "2026-08-07",
        preview: true,
      })
    ).catch(() => undefined);

    expect(tx.sequence).toEqual([]);
  });
});
