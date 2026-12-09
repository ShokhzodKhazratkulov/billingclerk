import { beforeEach, describe, expect, it, vi } from "vitest";

import { patch, session, txFor } from "./test-helpers";

const tripMocks = vi.hoisted(() => ({
  resolveSettlementSourcesTx: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: vi.fn(async () => {}) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/statement-email", () => ({ sendStatementEmail: vi.fn(async () => true) }));
vi.mock("@/lib/settlement-trip", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/settlement-trip")>();
  return {
    ...actual,
    resolveSettlementSourcesTx: tripMocks.resolveSettlementSourcesTx,
  };
});

let currentTx: unknown;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { PATCH } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  tripMocks.resolveSettlementSourcesTx.mockResolvedValue({
    directLoadIds: [],
    tripIds: [],
    tripChildLoadIds: [],
    coverageLoadIds: [],
  });
});

describe("PATCH /api/settlements — business-day source revalidation", () => {
  it.each([
    {
      name: "late New York evening in the next UTC day",
      periodStart: "2026-08-17T00:00:00.000Z",
      periodEnd: "2026-08-23T23:59:59.999Z",
      expectedStart: "2026-08-17T04:00:00.000Z",
      expectedEnd: "2026-08-24T03:59:59.999Z",
    },
    {
      name: "23-hour spring DST day",
      periodStart: "2026-03-08T00:00:00.000Z",
      periodEnd: "2026-03-08T23:59:59.999Z",
      expectedStart: "2026-03-08T05:00:00.000Z",
      expectedEnd: "2026-03-09T03:59:59.999Z",
    },
    {
      name: "25-hour fall DST day",
      periodStart: "2026-11-01T00:00:00.000Z",
      periodEnd: "2026-11-01T23:59:59.999Z",
      expectedStart: "2026-11-01T04:00:00.000Z",
      expectedEnd: "2026-11-02T04:59:59.999Z",
    },
  ])("reuses the preview eligibility window for $name", async ({
    periodStart,
    periodEnd,
    expectedStart,
    expectedEnd,
  }) => {
    currentTx = txFor("Draft", "Finalized", {
      periodStart: new Date(periodStart),
      periodEnd: new Date(periodEnd),
    });

    const response = await PATCH(patch({ id: "stmt1", status: "Finalized" }));

    expect(response.status).toBe(200);
    expect(tripMocks.resolveSettlementSourcesTx).toHaveBeenCalledTimes(1);
    const input = tripMocks.resolveSettlementSourcesTx.mock.calls[0][0];
    expect(input.periodStart.toISOString()).toBe(expectedStart);
    expect(input.periodEnd.toISOString()).toBe(expectedEnd);
  });
});
