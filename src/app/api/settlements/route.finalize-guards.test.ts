import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

/**
 * PATCH /api/settlements — finalize/void guard and edge-case scenarios.
 *
 * Split from a single 641-line file (LOC ceiling ratchet). The auto-email hook
 * scenarios live in ./route.test.ts; this file covers the finalize state-machine
 * guards (unconfirmed claim/COD proposals, chronology, overlap, QBO-Bill voiding
 * safety) that exercise the same mocked withOrg/tx harness. Shared fixtures
 * (session/txFor/patch) are in ./test-helpers.ts — vi.mock is hoisted per test
 * file, so this file declares its own mock block (identical to route.test.ts).
 */
import { session, txFor, patch } from "./test-helpers";

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: vi.fn(async () => {}) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/statement-email", () => ({ sendStatementEmail: vi.fn(async () => true) }));

// withOrg runs the route's callback against the scenario tx we install per test.
let currentTx: unknown;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { PATCH } from "./route";
import { sendStatementEmail } from "@/lib/statement-email";

const sendMail = sendStatementEmail as unknown as ReturnType<typeof vi.fn>;
let consoleInfo: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});
  sendMail.mockResolvedValue(true);
});

afterEach(() => {
  consoleInfo.mockRestore();
});

describe("PATCH /api/settlements — finalize/void guards", () => {
  it("refuses to finalize an unconfirmed claim proposal", async () => {
    currentTx = txFor("Draft", "Finalized", {
      lines: [{
        id: "claim1",
        kind: "deduction",
        loadId: "load1",
        sourceType: "claim",
        overrideReason: null,
        planId: null,
        amountCents: 1_000,
      }],
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringMatching(/confirm every/i) });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("blocks finalize on an unconfirmed COD line and returns the cash figures", async () => {
    // OWNER RULE (locked): COD is real money the driver already took, so the
    // owner must record what actually came back before the statement finalizes.
    // The 409 is STRUCTURED — the client opens the reconcile dialog from it.
    currentTx = txFor("Draft", "Finalized", {
      lines: [{
        id: "load-pay-1",
        kind: "load",
        loadId: "load1",
        sourceType: "load-pay",
        overrideReason: null,
        amountCents: 7_000,
        planId: null,
      }, {
        id: "cod1",
        kind: "cod-collected",
        loadId: "load1",
        sourceType: "cod",
        overrideReason: null,
        codPolicy: "companyShare",
        policySource: "org",
        proposedAmountCents: 3_000,
        amountCents: 3_000,
        planId: null,
        sourceSnapshot: {
          version: 1,
          allocationStatus: "confirmed",
          orderId: "order1",
          loadNumber: "COD-1",
          deliveryDate: "2026-07-04T00:00:00.000Z",
          paymentMethod: "COD",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          companyShareCents: 3_000,
          orgPolicyAtDraft: "companyShare",
          driverPolicyAtDraft: null,
        },
      }],
      proposalLoads: [{
        id: "load1",
        orderId: "order1",
        loadNumber: "COD-1",
        deliveryDate: new Date("2026-07-04T00:00:00.000Z"),
        paymentMethod: "COD",
        claimCents: 0,
        compensation: {
          allocationStatus: "Confirmed",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          netProfitCents: 3_000,
        },
      }],
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      unreconciledCod: [{
        lineId: "cod1",
        loadNumber: "COD-1",
        // Ceiling = the cash the driver collected, not the company share.
        collectedCents: 10_000,
        proposedCents: 3_000,
      }],
    });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("finalizes when the load's deliveryDate changed after Draft assembly (D-2026-0720)", async () => {
    // Real prod trap: draft assembled, then delivery dates repaired minutes
    // later → every COD line hard-failed "A COD source changed" forever. Date
    // edits are routine and never move money; only orderId/loadNumber pin
    // identity and the allocation-cents comparison still forces a rebuild
    // when money actually changed.
    //
    // The COD line here carries a typed overrideReason, so the reconcile gate is
    // already satisfied — this test isolates the date-drift path, NOT the gate.
    currentTx = txFor("Draft", "Finalized", {
      lines: [{
        id: "load-pay-1",
        kind: "load",
        loadId: "load1",
        sourceType: "load-pay",
        overrideReason: null,
        amountCents: 7_000,
        planId: null,
      }, {
        id: "cod1",
        kind: "cod-collected",
        loadId: "load1",
        sourceType: "cod",
        overrideReason: "COD collected in full from driver",
        codPolicy: "off",
        policySource: "org",
        proposedAmountCents: 0,
        amountCents: 0,
        planId: null,
        sourceSnapshot: {
          version: 1,
          allocationStatus: "confirmed",
          orderId: "order1",
          loadNumber: "COD-1",
          deliveryDate: "2026-07-19T15:51:33.141Z", // pre-repair timestamp
          paymentMethod: "COD",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          companyShareCents: 3_000,
          orgPolicyAtDraft: "off",
          driverPolicyAtDraft: null,
        },
      }],
      proposalLoads: [{
        id: "load1",
        orderId: "order1",
        loadNumber: "COD-1",
        deliveryDate: new Date("2026-07-15T04:00:00.000Z"), // repaired date
        paymentMethod: "COD",
        claimCents: 0,
        compensation: {
          allocationStatus: "Confirmed",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          netProfitCents: 3_000,
        },
      }],
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(200);
  });

  it("still refuses finalize when the COD allocation money changed after Draft assembly", async () => {
    currentTx = txFor("Draft", "Finalized", {
      lines: [{
        id: "load-pay-1",
        kind: "load",
        loadId: "load1",
        sourceType: "load-pay",
        overrideReason: null,
        amountCents: 7_000,
        planId: null,
      }, {
        id: "cod1",
        kind: "cod-collected",
        loadId: "load1",
        sourceType: "cod",
        overrideReason: null,
        codPolicy: "companyShare",
        policySource: "org",
        proposedAmountCents: 3_000,
        amountCents: 3_000,
        planId: null,
        sourceSnapshot: {
          version: 1,
          allocationStatus: "confirmed",
          orderId: "order1",
          loadNumber: "COD-1",
          deliveryDate: "2026-07-04T00:00:00.000Z",
          paymentMethod: "COD",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          companyShareCents: 3_000,
          orgPolicyAtDraft: "companyShare",
          driverPolicyAtDraft: null,
        },
      }],
      proposalLoads: [{
        id: "load1",
        orderId: "order1",
        loadNumber: "COD-1",
        deliveryDate: new Date("2026-07-04T00:00:00.000Z"),
        paymentMethod: "COD",
        claimCents: 0,
        compensation: {
          allocationStatus: "Confirmed",
          allocatedGrossCents: 12_000, // allocation re-confirmed with new money
          driverPayCents: 8_400,
          netProfitCents: 3_600,
        },
      }],
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(409);
  });

  it("a policy-diverged $0 COD line with a typed reason still finalizes", async () => {
    // A line override that zeroed a real proposal (inherited proposed money,
    // applied policy off) carries overrideReason for the audit trail; it never
    // blocks finalize.
    currentTx = txFor("Draft", "Finalized", {
      lines: [{
        id: "load-pay-d",
        kind: "load",
        loadId: "load1",
        sourceType: "load-pay",
        overrideReason: null,
        amountCents: 7_000,
        planId: null,
      }, {
        id: "cod-diverged",
        kind: "cod-collected",
        loadId: "load1",
        sourceType: "cod",
        overrideReason: "Driver kept COD per dispatch agreement",
        codPolicy: "off",
        policySource: "line",
        proposedAmountCents: 3_000,
        amountCents: 0,
        planId: null,
        sourceSnapshot: {
          version: 1,
          allocationStatus: "confirmed",
          orderId: "order1",
          loadNumber: "COD-D",
          deliveryDate: "2026-07-04T00:00:00.000Z",
          paymentMethod: "COD",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          companyShareCents: 3_000,
          orgPolicyAtDraft: "companyShare",
          driverPolicyAtDraft: null,
        },
      }],
      proposalLoads: [{
        id: "load1",
        orderId: "order1",
        loadNumber: "COD-D",
        deliveryDate: new Date("2026-07-04T00:00:00.000Z"),
        paymentMethod: "COD",
        claimCents: 0,
        compensation: {
          allocationStatus: "Confirmed",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          netProfitCents: 3_000,
        },
      }],
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(200);
  });

  it("blocks finalize on a $0 COD line under the off policy (cash still moved)", async () => {
    // "off" policy means "do not auto-deduct", NOT "no cash exists" — the driver
    // still physically took the customer's money. Without this the gate would
    // have a silent hole exactly where the DEFAULT org config sits
    // (parseOrgCodPolicy fails closed to "off").
    currentTx = txFor("Draft", "Finalized", {
      lines: [{
        id: "load-pay-1",
        kind: "load",
        loadId: "load1",
        sourceType: "load-pay",
        overrideReason: null,
        amountCents: 7_000,
        planId: null,
      }, {
        id: "cod0",
        kind: "cod-collected",
        loadId: "load1",
        sourceType: "cod",
        overrideReason: null,
        codPolicy: "off",
        policySource: "org",
        proposedAmountCents: 0,
        amountCents: 0,
        planId: null,
        sourceSnapshot: {
          version: 1,
          allocationStatus: "confirmed",
          orderId: "order1",
          loadNumber: "COD-0",
          deliveryDate: "2026-07-04T00:00:00.000Z",
          paymentMethod: "COD",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          companyShareCents: 3_000,
          orgPolicyAtDraft: "off",
          driverPolicyAtDraft: null,
        },
      }],
      proposalLoads: [{
        id: "load1",
        orderId: "order1",
        loadNumber: "COD-0",
        deliveryDate: new Date("2026-07-04T00:00:00.000Z"),
        paymentMethod: "COD",
        claimCents: 0,
        compensation: {
          allocationStatus: "Confirmed",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          netProfitCents: 3_000,
        },
      }],
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      unreconciledCod: [{ lineId: "cod0", collectedCents: 10_000, proposedCents: 0 }],
    });
  });

  it("snapshots the applied COD policy on finalize", async () => {
    currentTx = txFor("Draft", "Finalized", {
      lines: [{
        id: "load-pay-1",
        kind: "load",
        loadId: "load1",
        sourceType: "load-pay",
        overrideReason: null,
        amountCents: 7_000,
        planId: null,
      }, {
        id: "cod1",
        kind: "cod-collected",
        loadId: "load1",
        sourceType: "cod",
        overrideReason: "Driver confirmed cash",
        codPolicy: "companyShare",
        policySource: "driver",
        proposedAmountCents: 3_000,
        amountCents: 3_000,
        planId: null,
        sourceSnapshot: {
          version: 1,
          allocationStatus: "confirmed",
          orderId: "order1",
          loadNumber: "COD-1",
          deliveryDate: "2026-07-04T00:00:00.000Z",
          paymentMethod: "COD",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          companyShareCents: 3_000,
          orgPolicyAtDraft: "full",
          driverPolicyAtDraft: "companyShare",
        },
      }],
      proposalLoads: [{
        id: "load1",
        orderId: "order1",
        loadNumber: "COD-1",
        deliveryDate: new Date("2026-07-04T00:00:00.000Z"),
        paymentMethod: "COD",
        claimCents: 0,
        compensation: {
          allocationStatus: "Confirmed",
          allocatedGrossCents: 10_000,
          driverPayCents: 7_000,
          netProfitCents: 3_000,
        },
      }],
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(200);
    const tx = currentTx as ReturnType<typeof txFor>;
    const data = tx.settlement.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.codPolicySnapshot).toMatchObject({
      version: 1,
      appliedLabel: "Company share",
      lines: [expect.objectContaining({ policy: "companyShare", amountCents: 3_000 })],
    });
  });

  it("rejects a pre-PR-2 Draft instead of finalizing without proposal coverage", async () => {
    currentTx = txFor("Draft", "Finalized", { proposalSchemaVersion: null });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringMatching(/predates/i) });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("rejects finalize while another active statement overlaps the period", async () => {
    currentTx = txFor("Draft", "Finalized");
    const tx = currentTx as ReturnType<typeof txFor>;
    const original = tx.settlement.findFirst.getMockImplementation()!;
    tx.settlement.findFirst.mockImplementation((args: { where?: { id?: unknown } }) => {
      if (args.where?.id && typeof args.where.id === "object" && "not" in args.where.id) {
        return Promise.resolve({
          id: "overlap",
          status: "Draft",
          periodStart: new Date("2026-06-29T00:00:00Z"),
          periodEnd: new Date("2026-07-05T23:59:59Z"),
        });
      }
      return original(args);
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringMatching(/overlaps/i) });
  });

  it("rejects finalize with structured details when an earlier Draft blocks the ledger sequence", async () => {
    currentTx = txFor("Draft", "Finalized", {
      periodStart: new Date("2026-07-27T00:00:00Z"),
      periodEnd: new Date("2026-08-02T23:59:59Z"),
    });
    const tx = currentTx as ReturnType<typeof txFor>;
    const original = tx.settlement.findFirst.getMockImplementation()!;
    tx.settlement.findFirst.mockImplementation((args: {
      where?: { status?: unknown; periodEnd?: unknown };
    }) => {
      if (args.where?.status === "Draft" && args.where.periodEnd) {
        return Promise.resolve({
          id: "older-draft",
          status: "Draft",
          periodStart: new Date("2026-07-20T00:00:00Z"),
          periodEnd: new Date("2026-07-26T23:59:59Z"),
        });
      }
      return original(args);
    });

    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      code: "earlier_draft_blocks_finalize",
      blocker: {
        settlementId: "older-draft",
        status: "Draft",
        periodStart: "2026-07-20T00:00:00.000Z",
        periodEnd: "2026-07-26T23:59:59.000Z",
      },
    });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(tx.settlement.updateMany).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
    expect(consoleInfo).toHaveBeenCalledWith("settlement.expected_409", expect.objectContaining({
      code: "earlier_draft_blocks_finalize",
      current: expect.objectContaining({ settlementId: "stmt1", driverId: "drv1", periodStart: "2026-07-27T00:00:00.000Z", periodEnd: "2026-08-02T23:59:59.000Z" }),
      blocker: expect.objectContaining({ settlementId: "older-draft", periodStart: "2026-07-20T00:00:00.000Z", periodEnd: "2026-07-26T23:59:59.000Z" }),
    }));
  });

  it("finalizes a later Draft after the older Draft has been voided and no longer blocks", async () => {
    currentTx = txFor("Draft", "Finalized", {
      periodStart: new Date("2026-07-27T00:00:00Z"),
      periodEnd: new Date("2026-08-02T23:59:59Z"),
    });
    const tx = currentTx as ReturnType<typeof txFor>;
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: "stmt1" }])
      .mockResolvedValueOnce([{ id: "drv1" }])
      .mockResolvedValueOnce([{
        id: "previous",
        status: "Finalized",
        periodStart: new Date("2026-07-20T00:00:00Z"),
        ledgerVersion: 1,
        openingBalanceCents: 0,
        closingBalanceCents: 0,
        periodEnd: new Date("2026-07-26T23:59:59Z"),
      }]);

    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));

    expect(res.status).toBe(200);
    const data = tx.settlement.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({ status: "Finalized", ledgerVersion: 1 });
  });

  it("stamps opening, payout, and debt-only closing inside finalize", async () => {
    currentTx = txFor("Draft", "Finalized", {
      lines: [{
        id: "earning1",
        kind: "load",
        loadId: null,
        sourceType: "load-pay",
        amountCents: 10_000,
        planId: null,
      }],
    });
    const tx = currentTx as ReturnType<typeof txFor>;
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: "stmt1" }])
      .mockResolvedValueOnce([{ id: "drv1" }])
      .mockResolvedValueOnce([{
        id: "previous",
        status: "Finalized",
        periodStart: new Date("2026-06-22T00:00:00Z"),
        ledgerVersion: 1,
        openingBalanceCents: 0,
        closingBalanceCents: -5_000,
        periodEnd: new Date("2026-06-28T23:59:59Z"),
      }]);

    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(200);
    const data = tx.settlement.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({
      ledgerVersion: 1,
      openingBalanceCents: -5_000,
      payoutCents: 5_000,
      closingBalanceCents: 0,
    });
    // Reconcile invariant (the 2026-07-21 UAT guard): a finalize MUST stamp
    // ledgerVersion=1 AND ledger values that satisfy settleCarryForward's own
    // conservation law — available = payableLines + opening, then payout drains
    // available down to a non-negative floor with the remainder carried as
    // closing. Here: payable 10000 + opening (-5000) = 5000 available → payout
    // 5000, closing 0. The identity payout - closing === payableLines + opening
    // pins that no future finalize can desync payout from the lines (the exact
    // stale-payout-0 shape the UAT found never satisfies it), and ledgerVersion
    // MUST be 1 (a legacy NULL row can never be freshly finalized).
    expect(data.ledgerVersion).toBe(1);
    expect((data.payoutCents as number) - (data.closingBalanceCents as number))
      .toBe(10_000 + (-5_000)); // payout - closing === payableLines + opening
  });

  it("blocks voiding a ledger statement while a later statement depends on it", async () => {
    currentTx = txFor("Finalized", "Voided", { ledgerVersion: 1 });
    const tx = currentTx as ReturnType<typeof txFor>;
    const original = tx.settlement.findFirst.getMockImplementation()!;
    tx.settlement.findFirst.mockImplementation((args: { where?: { periodEnd?: unknown } }) => {
      if (args.where?.periodEnd) return Promise.resolve({ id: "later-statement" });
      return original(args);
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Voided", voidReason: "correction" }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringMatching(/later statement/i) });
  });

  it("blocks voiding a Paid statement whose cash payout has not been reversed", async () => {
    currentTx = txFor("Paid", "Voided", { ledgerVersion: 1, payoutCents: 25_000 });
    const res = await PATCH(patch({ id: "stmt1", status: "Voided", voidReason: "correction" }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringMatching(/formally reversed/i) });
    const tx = currentTx as ReturnType<typeof txFor>;
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(tx.settlement.updateMany).not.toHaveBeenCalled();
  });
});
