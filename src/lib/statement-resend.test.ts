import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const findMany = vi.fn();
const executeRaw = vi.fn();
const logActionCritical = vi.fn();
const systemActor = vi.fn((orgId: string, label: string) => {
  void label;
  return {
    orgId,
    userId: "system:statement-email",
    email: "statement-email@system.local",
    role: "system",
  };
});
vi.mock("@/lib/with-org", () => ({
  withOrg: (orgId: string, fn: (tx: unknown) => unknown) => {
    expect(orgId).toBe("org1");
    return fn({ notificationLog: { create, findMany }, $executeRaw: executeRaw });
  },
}));
vi.mock("@/lib/audit", () => ({
  systemActor: (orgId: string, label: string) => systemActor(orgId, label),
}));
vi.mock("@/lib/audit-critical", () => ({
  logActionCritical: (...args: unknown[]) => logActionCritical(...args),
}));

import {
  claimAutomaticStatementDelivery,
  claimStatementResend,
  recordStatementDeliveryFailure,
  recordStatementDeliverySuccess,
} from "./statement-resend";

beforeEach(() => {
  vi.clearAllMocks();
  create.mockResolvedValue({ id: "log" });
  findMany.mockResolvedValue([]);
  executeRaw.mockResolvedValue(1);
  logActionCritical.mockResolvedValue(undefined);
});

describe("claimStatementResend", () => {
  it("claims an org-scoped key for one settlement/request pair", async () => {
    create.mockResolvedValueOnce({ id: "log1" });
    await expect(claimStatementResend("org1", "stmt1", "req1")).resolves.toBe(true);
    expect(create).toHaveBeenCalledWith({
      data: {
        orgId: "org1",
        kind: "statement-manual-resend",
        dedupeKey: "stmt1:req1",
      },
    });
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it("blocks a fresh request id while any prior attempt lacks a sent receipt", async () => {
    findMany.mockResolvedValue([
      { kind: "statement-manual-resend", dedupeKey: "stmt1:req-ambiguous" },
    ]);

    await expect(claimStatementResend("org1", "stmt1", "req-new")).resolves.toBe(false);

    expect(create).not.toHaveBeenCalled();
  });

  it("allows an intentional later resend after the prior attempt has a sent receipt", async () => {
    findMany.mockResolvedValue([
      { kind: "statement-manual-resend", dedupeKey: "stmt1:req-old" },
      { kind: "statement-delivery-sent-email", dedupeKey: "stmt1:req-old" },
    ]);

    await expect(claimStatementResend("org1", "stmt1", "req-new")).resolves.toBe(true);

    expect(create).toHaveBeenCalledWith({
      data: {
        orgId: "org1",
        kind: "statement-manual-resend",
        dedupeKey: "stmt1:req-new",
      },
    });
  });

  it("allows a later request after a prior attempt has a known-failure receipt", async () => {
    findMany.mockResolvedValue([
      { kind: "statement-manual-resend", dedupeKey: "stmt1:req-old" },
      { kind: "statement-delivery-failed", dedupeKey: "stmt1:req-old" },
    ]);

    await expect(claimStatementResend("org1", "stmt1", "req-new")).resolves.toBe(true);

    expect(create).toHaveBeenCalledWith({
      data: {
        orgId: "org1",
        kind: "statement-manual-resend",
        dedupeKey: "stmt1:req-new",
      },
    });
  });

  it("blocks a manual resend while an automatic attempt has no terminal receipt", async () => {
    findMany.mockResolvedValue([
      { kind: "statement-auto-send", dedupeKey: "stmt1:auto-finalize" },
    ]);

    await expect(claimStatementResend("org1", "stmt1", "req-new")).resolves.toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("creates an automatic attempt row before finalize delivery", async () => {
    await expect(
      claimAutomaticStatementDelivery("org1", "stmt1", "auto-finalize")
    ).resolves.toBe(true);

    expect(create).toHaveBeenCalledWith({
      data: {
        orgId: "org1",
        kind: "statement-auto-send",
        dedupeKey: "stmt1:auto-finalize",
      },
    });
  });

  it("durably closes a known failure without claiming a send", async () => {
    await expect(
      recordStatementDeliveryFailure("org1", "stmt1", "req-failed")
    ).resolves.toBe(true);

    expect(create).toHaveBeenCalledWith({
      data: {
        orgId: "org1",
        kind: "statement-delivery-failed",
        dedupeKey: "stmt1:req-failed",
      },
    });
    expect(logActionCritical).not.toHaveBeenCalled();
  });

  it("records Telegram in the success ledger with the awaited sender audit", async () => {
    create.mockResolvedValueOnce({ id: "log2" });
    const actor = { orgId: "org1", userId: "u1", email: "admin@example.com", role: "admin" };
    await expect(recordStatementDeliverySuccess("org1", "stmt1", "req2", "telegram", actor)).resolves.toBe(true);
    expect(create).toHaveBeenLastCalledWith({ data: {
      orgId: "org1", kind: "statement-delivery-sent-telegram", dedupeKey: "stmt1:req2",
    } });
    expect(logActionCritical).toHaveBeenCalledWith(actor, expect.objectContaining({
      action: "settlement.statement.send",
      entityId: "stmt1",
      changes: { channel: "telegram" },
    }), expect.objectContaining({ notificationLog: { create, findMany } }));
  });

  it("returns false when the mandatory audit fails after the success-ledger insert", async () => {
    create.mockResolvedValueOnce({ id: "log3" });
    logActionCritical.mockRejectedValueOnce(new Error("audit unavailable"));
    const actor = { orgId: "org1", userId: "u1", email: "admin@example.com", role: "admin" };

    await expect(
      recordStatementDeliverySuccess("org1", "stmt1", "req3", "email", actor)
    ).resolves.toBe(false);
    expect(logActionCritical).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ action: "settlement.statement.send" }),
      expect.objectContaining({ notificationLog: { create, findMany } })
    );
  });

  it("uses a traceable system actor for automatic statement delivery", async () => {
    create.mockResolvedValueOnce({ id: "log4" });
    logActionCritical.mockResolvedValueOnce(undefined);

    await expect(
      recordStatementDeliverySuccess("org1", "stmt1", "auto-finalize", "email")
    ).resolves.toBe(true);
    expect(systemActor).toHaveBeenCalledWith("org1", "statement-email");
    expect(logActionCritical).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "system:statement-email" }),
      expect.objectContaining({ action: "settlement.statement.send" }),
      expect.anything()
    );
  });

  it("treats a duplicate claim as an idempotent replay", async () => {
    create.mockRejectedValueOnce({ code: "P2002" });
    await expect(claimStatementResend("org1", "stmt1", "req1")).resolves.toBe(false);
  });
});
