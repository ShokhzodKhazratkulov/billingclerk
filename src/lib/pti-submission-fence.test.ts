import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTOR, baseInput, fakeTx } from "@/lib/pti-fake-tx.fixture";
import { submitPti } from "@/lib/pti";
import type { Db } from "@/lib/pti-db";
import { reopenPtiSubmission } from "@/lib/pti-submission-fence";

const recovery = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pti-submit-recovery", () => ({ recoverPtiSubmit: recovery }));

beforeEach(() => { vi.resetAllMocks(); recovery.mockResolvedValue(null); });

function fenceTx(existing: { replacementClientMutationId: string } | null = null) {
  const findUnique = vi.fn(async () => existing);
  const create = vi.fn(async (args: { data: { replacementClientMutationId: string } }) => ({ id: "fence_1", replacementClientMutationId: args.data.replacementClientMutationId }));
  const auditCreate = vi.fn(async () => ({ id: "audit_1" }));
  return { tx: { ptiSubmissionFence: { findUnique, create }, auditLog: { create: auditCreate } } as unknown as Db, findUnique, create, auditCreate };
}

describe("durable submit identity fencing", () => {
  it("creates a server-generated replacement and records exact owner scope", async () => {
    const { tx, create, auditCreate } = fenceTx();
    const result = await reopenPtiSubmission(ACTOR, "old-mutation-1234", tx);
    expect(result).toMatchObject({ ok: true, inspection: null, photos: [] });
    if (!result.ok || !result.replacementClientMutationId) throw new Error("Missing fence token");
    expect(result.replacementClientMutationId).toMatch(/^pti-[0-9a-f-]{36}$/);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: { orgId: ACTOR.orgId, driverId: ACTOR.driverId, clientMutationId: "old-mutation-1234", replacementClientMutationId: result.replacementClientMutationId } }));
    expect(auditCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ orgId: ACTOR.orgId, userId: ACTOR.userId, action: "pti.submission.reopen", entityType: "PtiSubmissionFence", entityId: "fence_1", route: "POST /api/mobile/v1/pti/reopen" }) });
  });
  it("replays an existing fence with the same replacement identity", async () => {
    const { tx, create, auditCreate } = fenceTx({ replacementClientMutationId: "stable-replacement-1234" });
    expect(await reopenPtiSubmission(ACTOR, "old-mutation-1234", tx)).toEqual({ ok: true, inspection: null, replacementClientMutationId: "stable-replacement-1234", photos: [] });
    expect(create).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });
  it("does not grant reopen permission if its critical audit fails", async () => {
    const { tx, auditCreate } = fenceTx();
    auditCreate.mockRejectedValueOnce(new Error("Audit unavailable"));
    await expect(reopenPtiSubmission(ACTOR, "old-mutation-1234", tx)).rejects.toMatchObject({ name: "CriticalAuditError", action: "pti.submission.reopen" });
  });
  it("returns accepted report/photo receipts before considering any fence", async () => {
    const { tx, create, findUnique } = fenceTx();
    const inspection = { id: "already-accepted" };
    const photos = [{ id: "photo_1", clientMutationId: "photo-request-1234" }];
    recovery.mockResolvedValue({ inspection, photoReceipts: photos, referencedKeys: new Set(["server-only-file-key"]) });
    expect(await reopenPtiSubmission(ACTOR, "old-mutation-1234", tx)).toEqual({ ok: true, inspection, replacementClientMutationId: null, photos });
    expect(create).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });
  it("refuses a delayed fenced submission before template, evidence or inspection writes", async () => {
    const { tx, create } = fakeTx();
    vi.mocked(tx.ptiSubmissionFence.findUnique).mockResolvedValue({ id: "fence_1", orgId: ACTOR.orgId, driverId: ACTOR.driverId!, clientMutationId: baseInput().clientMutationId, replacementClientMutationId: "new-id", createdAt: new Date() });
    expect(await submitPti(ACTOR, baseInput(), tx)).toEqual({ ok: false, reason: "submission_superseded" });
    expect(tx.ptiChecklistTemplate.findFirst).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(tx.ptiSubmissionFence.findUnique).toHaveBeenCalledWith({ where: { orgId_driverId_clientMutationId: { orgId: ACTOR.orgId, driverId: ACTOR.driverId, clientMutationId: baseInput().clientMutationId } }, select: { replacementClientMutationId: true } });
  });
  it("does not mint a fence without a driver", async () => {
    const { tx, create } = fenceTx();
    expect(await reopenPtiSubmission({ ...ACTOR, driverId: null }, "old-mutation-1234", tx)).toEqual({ ok: false, reason: "no_driver_profile" });
    expect(recovery).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
