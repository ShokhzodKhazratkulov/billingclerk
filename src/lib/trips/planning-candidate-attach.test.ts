import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { OrgSession } from "@/lib/require-auth";
import {
  attachPreparedTripPlanningCandidates,
  prepareTripPlanningCandidateSelections,
} from "./planning-candidate-attach";

const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.test",
  role: "dispatcher",
} as OrgSession;

function client(rows: unknown[]): Prisma.TransactionClient {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    tripPlanningCandidate: {
      findMany: vi.fn().mockResolvedValue(rows),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    tripPlanningCandidateCommand: { create: vi.fn().mockResolvedValue({}) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  } as unknown as Prisma.TransactionClient;
}

describe("atomic Trip-create planning-candidate attachment", () => {
  it("locks ids in stable order and rejects stale or already-attached selections", async () => {
    const stale = client([
      { id: "candidate-a", status: "Active", version: 2, tripId: null },
      { id: "candidate-b", status: "Active", version: 1, tripId: null },
    ]);
    const result = await prepareTripPlanningCandidateSelections(stale, "org-a", [
      { id: "candidate-b", expectedVersion: 1 },
      { id: "candidate-a", expectedVersion: 1 },
    ]);
    expect(result).toMatchObject({
      ok: false,
      code: "planning_candidate_stale",
      currentVersion: 2,
    });
    expect(vi.mocked(stale.$executeRaw).mock.calls.map((call) => call[1])).toEqual([
      "org-a:trip-planning-candidate:candidate-a",
      "org-a:trip-planning-candidate:candidate-b",
    ]);

    const attached = client([
      { id: "candidate-a", status: "Active", version: 1, tripId: "trip-old" },
    ]);
    await expect(prepareTripPlanningCandidateSelections(attached, "org-a", [
      { id: "candidate-a", expectedVersion: 1 },
    ])).resolves.toMatchObject({ ok: false, code: "planning_candidate_already_attached" });
  });

  it("CAS-attaches every prepared item and journals/audits it in the same transaction", async () => {
    const tx = client([
      { id: "candidate-a", status: "Active", version: 1, tripId: null },
      { id: "candidate-b", status: "Active", version: 4, tripId: null },
    ]);
    const prepared = await prepareTripPlanningCandidateSelections(tx, "org-a", [
      { id: "candidate-a", expectedVersion: 1 },
      { id: "candidate-b", expectedVersion: 4 },
    ]);
    if (!prepared.ok) throw new Error("test setup did not prepare candidates");
    await attachPreparedTripPlanningCandidates(tx, actor, {
      tripId: "trip-new",
      tripRequestId: "trip-create-request",
      route: "/api/trips",
      prepared,
    });
    expect(tx.tripPlanningCandidate.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.tripPlanningCandidate.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        orgId: "org-a",
        id: "candidate-b",
        status: "Active",
        version: 4,
        tripId: null,
      },
      data: {
        tripId: "trip-new",
        updatedByUserId: "user-a",
        version: { increment: 1 },
      },
    });
    expect(tx.tripPlanningCandidateCommand.create).toHaveBeenCalledTimes(2);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(2);
  });

  it("throws on an impossible post-lock CAS loss so the caller transaction rolls back", async () => {
    const tx = client([
      { id: "candidate-a", status: "Active", version: 1, tripId: null },
    ]);
    vi.mocked(tx.tripPlanningCandidate.updateMany).mockResolvedValue({ count: 0 });
    const prepared = await prepareTripPlanningCandidateSelections(tx, "org-a", [
      { id: "candidate-a", expectedVersion: 1 },
    ]);
    if (!prepared.ok) throw new Error("test setup did not prepare candidate");
    await expect(attachPreparedTripPlanningCandidates(tx, actor, {
      tripId: "trip-new",
      tripRequestId: "trip-create-request",
      route: "/api/trips",
      prepared,
    })).rejects.toThrow("changed after its transaction lock");
    expect(tx.tripPlanningCandidateCommand.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});
