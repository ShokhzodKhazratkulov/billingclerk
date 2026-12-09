import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { InspectionDamageVM } from "@/lib/inspection-shared";
import { buildClaimEvidenceView, evidenceUnselectableReason } from "./claim-evidence-view";
import { linkDamages } from "./claim-evidence";
import type { ClaimActor } from "./claim";

vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => undefined), moneyEditChanges: vi.fn(() => null) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: vi.fn(async () => undefined) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

/**
 * §8.11 — C-17 / C-18 PARITY: the client decision module
 * (claim-evidence-view.ts) and the server writer (linkDamages) are fed the
 * SAME fixtures and must accept exactly the same marks and refuse each
 * unselectable one with the same code. Fixtures A and B are REACHABLE
 * states; Fixture C is SYNTHETIC (a row linkDamages can never produce —
 * §5.3 step 5 refuses an unsigned phase before any insert) and pins only the
 * ORDERING: the sealed-ness question precedes the duplicate question.
 */
const SIGNED = "2026-08-20T10:00:00.000Z";

function mark(id: string, phase: "Pickup" | "Delivery", code = "S"): InspectionDamageVM {
  return { id, phase, code, area: null, note: null, view: "left", x: 0.3, y: 0.4, anchorPhotoId: null };
}

interface Fixture {
  damages: InspectionDamageVM[];
  pickupSignedAt: string | null;
  deliverySignedAt: string | null;
  linkedDamageIds: string[];
}

/** A fake tx over ONE claim + ONE inspection + the fixture's marks/links.
 *  Refuses (by construction) any write the parity would otherwise hide. */
function fakeTx(fx: Fixture) {
  const created: Record<string, unknown>[] = [];
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "claim_1", status: "Open", version: 0, approvedAmountCents: null, claimedAmountCents: 0, reserveAmountCents: null, deductibleCents: null, customerId: null, submittedAt: null }]),
    $executeRaw: vi.fn(async () => 1),
    claim: {
      findFirst: vi.fn(async () => ({ inspectionId: "insp_1", vehicleId: "veh_1" })),
      update: vi.fn(async () => ({ version: 1 })),
    },
    loadInspection: {
      findFirst: vi.fn(async () => ({
        status: fx.deliverySignedAt ? "Completed" : fx.pickupSignedAt ? "PickupSigned" : "Draft",
        pickupSignedAt: fx.pickupSignedAt ? new Date(fx.pickupSignedAt) : null,
        deliverySignedAt: fx.deliverySignedAt ? new Date(fx.deliverySignedAt) : null,
        vehicleId: "veh_1",
      })),
    },
    inspectionDamage: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        fx.damages.filter((d) => where.id.in.includes(d.id)).map((d) => ({ id: d.id, phase: d.phase, code: d.code }))
      ),
    },
    claimDamageLink: {
      findMany: vi.fn(async ({ where }: { where: { damageId?: { in: string[] } } }) => {
        if (where.damageId) return fx.linkedDamageIds.filter((id) => where.damageId!.in.includes(id)).map((damageId) => ({ damageId }));
        return created;
      }),
      createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
        created.push(...data);
        return { count: data.length };
      }),
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, created };
}

const actor: ClaimActor = {
  session: { orgId: "org_a", userId: "u", email: "a@x.test", role: "admin" },
  route: "test",
};

/** Ask the server, one mark at a time, so refusals are attributable. */
async function serverVerdict(fx: Fixture, damageId: string): Promise<"accept" | string> {
  const { tx, created } = fakeTx(fx);
  const res = await linkDamages(tx, "org_a", "claim_1", 0, [damageId], actor);
  if (res.ok) {
    expect(created.map((c) => c.damageId)).toEqual([damageId]);
    return "accept";
  }
  expect(created).toEqual([]);
  return res.refusal.code;
}

async function parity(fx: Fixture) {
  const view = buildClaimEvidenceView(fx);
  const accepted: string[] = [];
  const refused: Record<string, string> = {};
  for (const d of fx.damages) {
    const verdict = await serverVerdict(fx, d.id);
    if (verdict === "accept") accepted.push(d.id);
    else refused[d.id] = verdict;
  }
  return { view, accepted, refused };
}

const FIXTURE_A: Fixture = {
  damages: [mark("P1", "Pickup"), mark("P2", "Pickup", "D"), mark("D1", "Delivery", "MD")],
  pickupSignedAt: SIGNED,
  deliverySignedAt: SIGNED,
  linkedDamageIds: ["D1"],
};

const FIXTURE_B: Fixture = {
  damages: [mark("P1", "Pickup"), mark("D2", "Delivery")],
  pickupSignedAt: SIGNED,
  deliverySignedAt: null,
  linkedDamageIds: [],
};

describe("claim evidence — client view ⇄ server writer parity (C-17 / C-18)", () => {
  it("Fixture A (both signed, D1 already linked): Pickup marks ARE selectable (R1-F7); D1 is already-linked; origin marks always present", async () => {
    const { view, accepted, refused } = await parity(FIXTURE_A);
    expect(view.selectable.map((c) => c.id)).toEqual(["P1", "P2"]);
    expect(view.reasonsUnselectable).toEqual({ D1: "already-linked" });
    expect(view.originMarks.map((c) => c.id)).toEqual(["P1", "P2"]);
    expect(view.deliveryMarks.map((c) => c.id)).toEqual(["D1"]);
    expect(view.originMarks.map((c) => c.n)).toEqual([1, 2]);
    expect(view.deliveryMarks.map((c) => c.n)).toEqual([1]);
    expect(accepted).toEqual(view.selectable.map((c) => c.id));
    expect(refused).toEqual(view.reasonsUnselectable);
  });

  it("Fixture B (delivery UNSIGNED): P1 selectable, D2 phase-unsigned, originMarks still present (C-18)", async () => {
    const { view, accepted, refused } = await parity(FIXTURE_B);
    expect(view.selectable.map((c) => c.id)).toEqual(["P1"]);
    expect(view.reasonsUnselectable).toEqual({ D2: "phase-unsigned" });
    expect(view.originMarks.map((c) => c.id)).toEqual(["P1"]);
    expect(accepted).toEqual(["P1"]);
    expect(refused).toEqual({ D2: "phase-unsigned" });
  });

  it("Fixture C (SYNTHETIC — unreachable: unsigned AND already linked): sealed-ness precedes the duplicate question", () => {
    const reason = evidenceUnselectableReason(
      { id: "D3", phase: "Delivery" },
      { pickupSignedAt: SIGNED, deliverySignedAt: null },
      new Set(["D3"])
    );
    expect(reason).toBe("phase-unsigned");
  });

  it("the server writes NOTHING when any requested id is unselectable (C-4: no silent skip)", async () => {
    const { tx, created } = fakeTx(FIXTURE_A);
    const res = await linkDamages(tx, "org_a", "claim_1", 0, ["P1", "D1"], actor);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusal.code).toBe("already-linked");
    expect(created).toEqual([]);
  });
});
