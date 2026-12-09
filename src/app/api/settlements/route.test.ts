import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * PATCH /api/settlements — statement auto-email hook (Phase 1a delivery gap, C-7
 * at-most-once). The finalize branch (Draft→Finalized) is the ONLY transition that
 * auto-emails the driver; payout/void must NOT. A rejected sendStatementEmail must
 * never break the PATCH response (best-effort, post-tx).
 *
 * withOrg is mocked to run the route callback against a controllable per-scenario
 * `tx`, so the transition branch under test is what's exercised (not the real DB).
 * requireRole returns a fixed session (mirrors settings/route.test.ts: the guard
 * ordering isn't what's under test here). settlement.ts / statement.ts are REAL
 * (pure state-machine + payroll-id logic). logAction / sendStatementEmail /
 * captureError are spies.
 *
 * Split from a single 641-line file (LOC ceiling ratchet). This file keeps the
 * auto-email hook scenarios; the finalize/void guard and edge-case scenarios
 * live in ./route.finalize-guards.test.ts. Shared fixtures (session/txFor/patch)
 * are in ./test-helpers.ts — vi.mock is hoisted per test file, so each split
 * file declares its own mock block.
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
import { captureError } from "@/lib/observe";

const sendMail = sendStatementEmail as unknown as ReturnType<typeof vi.fn>;
const captured = captureError as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  sendMail.mockResolvedValue(true);
});

describe("PATCH /api/settlements — statement auto-email hook", () => {
  it("maps an adapter-wrapped PostgreSQL deadlock victim to a retryable 409", async () => {
    currentTx = txFor("Draft", "Finalized");
    const tx = currentTx as ReturnType<typeof txFor>;
    tx.$queryRaw.mockRejectedValueOnce({
      meta: { driverAdapterError: { cause: { code: "40P01", message: "deadlock detected" } } },
    });
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: expect.stringMatching(/retry from a fresh preview/i),
    });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("fires the auto-email exactly once on a successful Draft→Finalized finalize", async () => {
    currentTx = txFor("Draft", "Finalized");
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith("org1", "stmt1");
  });

  it("does NOT auto-email on a Finalized→Paid payout", async () => {
    currentTx = txFor("Finalized", "Paid");
    const res = await PATCH(patch({ id: "stmt1", status: "Paid" }));
    expect(res.status).toBe(200);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("does NOT auto-email on a void (Finalized→Voided)", async () => {
    currentTx = txFor("Finalized", "Voided");
    const res = await PATCH(patch({ id: "stmt1", status: "Voided", voidReason: "correction" }));
    expect(res.status).toBe(200);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("does NOT auto-email on a draft void (Draft→Voided)", async () => {
    currentTx = txFor("Draft", "Voided");
    const res = await PATCH(patch({ id: "stmt1", status: "Voided", voidReason: "abandoned" }));
    expect(res.status).toBe(200);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("does NOT auto-email on a same-state metadata-only edit (notes on a Draft)", async () => {
    currentTx = txFor("Draft", "Draft");
    const res = await PATCH(patch({ id: "stmt1", notes: "just a note" }));
    expect(res.status).toBe(200);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("void of a QBO-pushed statement writes the orphaned-Bill Error annotation (P2-1 review F1)", async () => {
    // The Bill already exists in QBO; voiding here must leave a LOUD marker
    // naming the Bill to remove by hand — otherwise it stays silently payable.
    currentTx = txFor("Finalized", "Voided", { qboBillId: "BILL-9", statementNumber: 4 });
    const res = await PATCH(patch({ id: "stmt1", status: "Voided", voidReason: "correction" }));

    expect(res.status).toBe(200);
    const tx = currentTx as ReturnType<typeof txFor>;
    const data = (tx.settlement.updateMany.mock.calls[0][0] as { data: Record<string, unknown> })
      .data;
    expect(data.status).toBe("Voided");
    expect(data.qboStatus).toBe("Error");
    expect(String(data.qboLastError)).toContain("BILL-9");
    expect(String(data.qboLastError)).toContain("S4-stmt1"); // billDocNumber of the fixture
  });

  it("void of a never-pushed statement carries NO QBO annotation", async () => {
    currentTx = txFor("Finalized", "Voided");
    await PATCH(patch({ id: "stmt1", status: "Voided", voidReason: "correction" }));

    const tx = currentTx as ReturnType<typeof txFor>;
    const data = (tx.settlement.updateMany.mock.calls[0][0] as { data: Record<string, unknown> })
      .data;
    expect(data.status).toBe("Voided");
    expect("qboStatus" in data).toBe(false);
    expect("qboLastError" in data).toBe(false);
  });

  it("a rejected sendStatementEmail never breaks the finalize response (.catch keeps it best-effort)", async () => {
    currentTx = txFor("Draft", "Finalized");
    sendMail.mockRejectedValue(new Error("mail path blew up"));
    const res = await PATCH(patch({ id: "stmt1", status: "Finalized" }));
    expect(res.status).toBe(200); // finalize still succeeded
    expect(captured).toHaveBeenCalled(); // the rejection was captured, not thrown
  });
});
