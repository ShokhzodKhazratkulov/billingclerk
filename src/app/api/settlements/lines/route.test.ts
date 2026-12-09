import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session = { orgId: "org1", role: "dispatcher", email: "d@example.com", userId: "u1" };
const requireRole = vi.fn(async (...args: [string[]]) => { void args; return session; });
const withOrg = vi.fn();
const logActionCritical = vi.fn(async (...args: [unknown, unknown, unknown]) => { void args; });

vi.mock("@/lib/require-role", () => ({ requireRole: (roles: string[]) => requireRole(roles) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (orgId: string, callback: unknown) => withOrg(orgId, callback) }));
vi.mock("@/lib/audit-critical", () => ({
  logActionCritical: (actor: unknown, entry: unknown, tx: unknown) =>
    logActionCritical(actor, entry, tx),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/db", () => ({ default: {} }));

import { PATCH } from "./route";

function request(over: Record<string, unknown> = {}) {
  return new NextRequest("http://x/api/settlements/lines", {
    method: "PATCH",
    body: JSON.stringify({
      settlementId: "stmt1",
      lineId: "line1",
      expectedVersion: 2,
      action: "adjust",
      amountCents: 2_500,
      reason: "Partial cash collected",
      ...over,
    }),
  });
}

function txFor(options: {
  status?: string;
  version?: number;
  sourceType?: string;
  kind?: string;
  amountCents?: number;
  sourceSnapshot?: unknown;
  codPolicy?: string | null;
}) {
  const settlementUpdate = vi.fn(async () => ({}));
  const lineUpdate = vi.fn(async () => ({}));
  let settlementReads = 0;
  const line = {
    id: "line1",
    settlementId: "stmt1",
    orgId: "org1",
    sourceType: options.sourceType ?? "cod",
    kind: options.kind ?? "cod-collected",
    amountCents: options.amountCents ?? 10_000,
    proposedAmountCents: 10_000,
    codPolicy: options.codPolicy === undefined ? "full" : options.codPolicy,
    policySource: "org",
    overrideReason: null,
    sourceSnapshot: options.sourceSnapshot ?? {
      version: 1,
      allocationStatus: "confirmed",
      orderId: "order1",
      loadNumber: "L-1",
      deliveryDate: "2026-07-10T00:00:00.000Z",
      paymentMethod: "COD",
      allocatedGrossCents: 10_000,
      driverPayCents: 7_000,
      companyShareCents: 3_000,
      orgPolicyAtDraft: "full",
      driverPolicyAtDraft: null,
    },
  };
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "stmt1" }]),
    settlement: {
      findFirst: vi.fn(async () => {
        settlementReads += 1;
        if (settlementReads === 1) {
          return { id: "stmt1", status: options.status ?? "Draft", version: options.version ?? 2 };
        }
        return {
          id: "stmt1",
          status: "Draft",
          version: 3,
          periodStart: new Date(),
          periodEnd: new Date(),
          lines: [{ ...line, amountCents: 2_500 }],
          driver: { name: "Pat" },
        };
      }),
      update: settlementUpdate,
    },
    settlementLine: {
      findFirst: vi.fn(async () => line),
      update: lineUpdate,
    },
  };
  withOrg.mockImplementation((_orgId: string, callback: (client: typeof tx) => unknown) => callback(tx));
  return { tx, settlementUpdate, lineUpdate };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/settlements/lines", () => {
  it("server-gates edits to Draft status", async () => {
    txFor({ status: "Finalized" });
    const response = await PATCH(request());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringMatching(/immutable/i) });
  });

  it("rejects a stale expectedVersion", async () => {
    txFor({ version: 3 });
    const response = await PATCH(request());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ currentVersion: 3 });
  });

  it("cannot use the proposal endpoint to edit arbitrary manual money", async () => {
    txFor({ sourceType: "manual", kind: "deduction" });
    const response = await PATCH(request());
    expect(response.status).toBe(403);
  });

  it("updates a bounded COD decision and increments the Draft version", async () => {
    const h = txFor({});
    const response = await PATCH(request({ codPolicy: "companyShare", amountCents: 2_500 }));
    expect(response.status).toBe(200);
    expect(h.lineUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        amountCents: 2_500,
        codPolicy: "companyShare",
        policySource: "line",
      }),
    }));
    expect(h.settlementUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { version: 3 } }));
    expect(logActionCritical).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ action: "settlement.proposal.adjust", entityId: "line1" }),
      h.tx
    );
  });

  it("returns no success when the proposal audit fails, so the transaction rolls back", async () => {
    const h = txFor({});
    logActionCritical.mockRejectedValueOnce(new Error("audit unavailable"));

    const response = await PATCH(request());

    expect(response.status).toBe(500);
    expect(h.lineUpdate).toHaveBeenCalled();
    expect(h.settlementUpdate).toHaveBeenCalled();
    expect(h.tx.settlement.findFirst).toHaveBeenCalledTimes(1);
  });

  it("rejects COD recovery above allocated gross", async () => {
    txFor({});
    const response = await PATCH(request({ amountCents: 10_001 }));
    expect(response.status).toBe(400);
  });

  // OWNER RULE (locked): policy computes the PREFILL, not the ceiling. An owner
  // whose driver hands back more than the company-share amount must be able to
  // record it, or the difference silently leaves the books. The surviving limit
  // is physical — allocated gross — pinned by the test above.
  it("allows a recovery above the company share (policy prefills, owner decides)", async () => {
    const h = txFor({ codPolicy: "off", amountCents: 0 });
    const response = await PATCH(request({ amountCents: 3_001, codPolicy: "companyShare" }));
    expect(response.status).toBe(200);
    expect(h.lineUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ amountCents: 3_001, codPolicy: "companyShare" }),
    }));
  });

  it("cannot enable recovery on a legacy COD decision without confirmed P6 allocation", async () => {
    txFor({
      codPolicy: "off",
      amountCents: 0,
      sourceSnapshot: {
        version: 1,
        allocationStatus: "unavailable",
        orderId: "order1",
        loadNumber: "L-1",
        deliveryDate: null,
        paymentMethod: "COD",
        allocatedGrossCents: 0,
        driverPayCents: 0,
        companyShareCents: 0,
        orgPolicyAtDraft: "off",
        driverPolicyAtDraft: null,
      },
    });
    const response = await PATCH(request({ codPolicy: "full", amountCents: 0 }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringMatching(/allocation/i) });
  });

  it("allows a claim proposal to be removed but never a COD proposal", async () => {
    const claim = txFor({
      sourceType: "claim",
      kind: "deduction",
      sourceSnapshot: { version: 1, loadNumber: "L-1", claimCents: 1_000 },
      codPolicy: null,
    });
    const removed = await PATCH(request({ action: "remove", amountCents: undefined, reason: "Carrier absorbed claim" }));
    expect(removed.status).toBe(200);
    expect(claim.lineUpdate).toHaveBeenCalledWith({
      where: { id: "line1" },
      data: { amountCents: 0, overrideReason: "Carrier absorbed claim" },
    });

    txFor({});
    const cod = await PATCH(request({ action: "remove", amountCents: undefined }));
    expect(cod.status).toBe(400);
  });
});
