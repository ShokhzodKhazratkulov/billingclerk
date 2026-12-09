import { describe, it, expect, vi } from "vitest";

/**
 * `logActionCritical` — the fail-CLOSED audit writer (plan §9).
 *
 * The one property that matters, and that `logAction` deliberately does NOT
 * have: a failed insert must reach the caller. The row shape is shared with
 * `logAction` through `buildAuditLogData`, so it is asserted here only enough
 * to prove masking is not bypassed on this path.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import type { Prisma } from "@prisma/client";
import { logActionCritical, CriticalAuditError } from "./audit-critical";
import { logAction } from "./audit";

const actor = { orgId: "org1", userId: "u1", email: "a@b.c", role: "admin" };

function txWith(create: (args: { data: Record<string, unknown> }) => Promise<unknown>) {
  return { auditLog: { create } } as unknown as Prisma.TransactionClient;
}

describe("logActionCritical", () => {
  it("writes the row on the caller's tx", async () => {
    const rows: Record<string, unknown>[] = [];
    const tx = txWith(async ({ data }) => {
      rows.push(data);
      return data;
    });

    await logActionCritical(actor, { action: "x.y", entityType: "Load", entityId: "l1" }, tx);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orgId: "org1",
      userId: "u1",
      userEmail: "a@b.c",
      role: "admin",
      action: "x.y",
      entityType: "Load",
      entityId: "l1",
    });
  });

  it("THROWS CriticalAuditError when the insert fails — the caller's tx must not commit", async () => {
    const tx = txWith(async () => {
      throw new Error("permission denied for table AuditLog");
    });

    await expect(logActionCritical(actor, { action: "x.y" }, tx)).rejects.toBeInstanceOf(
      CriticalAuditError
    );
  });

  it("carries the underlying database error as `cause`", async () => {
    const underlying = new Error("deadlock detected");
    const tx = txWith(async () => {
      throw underlying;
    });

    await expect(logActionCritical(actor, { action: "x.y" }, tx)).rejects.toMatchObject({
      cause: underlying,
      action: "x.y",
    });
  });

  it("masks secrets exactly like the fail-open writer (one shared row builder)", async () => {
    const criticalRows: Record<string, unknown>[] = [];
    const openRows: Record<string, unknown>[] = [];
    const changes = { after: { api_key: "sk-live-123", note: "fine" } };

    await logActionCritical(
      actor,
      { action: "settings.write", changes },
      txWith(async ({ data }) => {
        criticalRows.push(data);
        return data;
      })
    );
    await logAction(
      actor,
      { action: "settings.write", changes },
      txWith(async ({ data }) => {
        openRows.push(data);
        return data;
      })
    );

    expect(criticalRows[0].changes).toBe(openRows[0].changes);
    expect(String(criticalRows[0].changes)).toContain("***redacted***");
    expect(String(criticalRows[0].changes)).not.toContain("sk-live-123");
  });

  it("by contrast, logAction SWALLOWS the same failure (the contract that differs)", async () => {
    const tx = txWith(async () => {
      throw new Error("permission denied for table AuditLog");
    });
    await expect(logAction(actor, { action: "x.y" }, tx)).resolves.toBeUndefined();
  });
});
