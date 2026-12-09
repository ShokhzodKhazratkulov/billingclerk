/**
 * B3 — settlement money-orchestration races (audit #7 test-gap + #14 fix).
 *
 * API-driven: Playwright's `request` fixture carries the seeded signed-cookie
 * session (storageState from global-setup), and seeding/assertions go straight
 * to the DB via Prisma (pg.Pool + PrismaPg — the Prisma-7 adapter pattern from
 * settlement-statement.spec.ts). No UI driving: these are route-orchestration
 * guarantees, asserted at the layer they live.
 *
 * Scenarios (each on its OWN per-run driver so the per-driver period-overlap
 * guard and statement numbering never cross-contaminate):
 *  1. VOID-REVERSAL — finalize draws a 1-installment plan to Completed; void
 *     restores appliedCents, REOPENS the plan, releases the loads.
 *  2. CONCURRENT-CLAIM 409 — a load drafted on statement A (driver A), then
 *     reassigned and drafted on statement B (driver B): finalizing A claims it,
 *     finalizing B must 409, and the load stays settled on A.
 *  3. STALE-DRAW 409 — the plan advanced between draft assembly and finalize:
 *     finalize must 409 with ZERO partial writes (status stays Draft).
 *  4. AUDIT #14 — CONCURRENT double-finalize of a deductions-only draft (the
 *     path with no loads, which the claim guard never covered) must draw the
 *     plan EXACTLY ONE installment and assign ONE statement number. The
 *     Settlement row FOR UPDATE lock serializes; the loser no-ops.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import {
  test,
  expect,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";
import { deleteLoadsWithMirrors } from "./fixtures";

const RUN = `RACE-${Date.now().toString(36)}`;

let prisma: PrismaClient | null = null;
let pool: pg.Pool | null = null;
const loadIds: string[] = [];
const driverIds: string[] = [];
const planIds: string[] = [];
const settlementIds: string[] = [];
function db(): PrismaClient {
  if (!prisma) {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  }
  return prisma;
}

test.afterAll(async () => {
  if (prisma) {
    await prisma.settlement.deleteMany({ where: { id: { in: settlementIds }, orgId: orgId() } });
    await prisma.deductionPlan.deleteMany({ where: { id: { in: planIds }, orgId: orgId() } });
    await deleteLoadsWithMirrors(loadIds, orgId());
    await prisma.driver.deleteMany({ where: { id: { in: driverIds }, orgId: orgId() } });
  }
  await prisma?.$disconnect();
  await pool?.end();
  prisma = null;
  pool = null;
});

function orgId(): string {
  const id = process.env.E2E_SEEDED_ORG_ID;
  expect(id, "global-setup must expose the seeded org id").toBeTruthy();
  return id!;
}

/** ISO date-day strings for a period comfortably containing "now". */
function period(): { periodStart: string; periodEnd: string } {
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  return { periodStart: day(-3), periodEnd: day(3) };
}

async function mkDriver(name: string) {
  const row = await db().driver.create({
    data: { orgId: orgId(), name: `${RUN} ${name}`, marginPercent: 30, type: "Company Driver" },
  });
  driverIds.push(row.id);
  return row;
}

async function mkDeliveredLoad(driverId: string, tag: string) {
  const row = await db().load.create({
    data: {
      orgId: orgId(),
      customerName: `${RUN} Broker`,
      loadNumber: `${RUN}-${tag}`,
      origin: "Dallas, TX",
      destination: "Austin, TX",
      status: "Delivered",
      driverId,
      pickupDate: new Date(),
      deliveryDate: new Date(),
      financials: {
        create: { orgId: orgId(), grossRate: 100_000, driverPay: 70_000, netProfit: 30_000, invoiceStatus: "Pending" },
      },
    },
  });
  loadIds.push(row.id);
  return row;
}

async function mkPlan(driverId: string, totalCents: number, installments: number) {
  const row = await db().deductionPlan.create({
    data: {
      orgId: orgId(),
      driverId,
      description: `${RUN} plan`,
      totalAmountCents: totalCents,
      installments,
      perInstallmentCents: Math.round(totalCents / installments),
      appliedCents: 0,
      status: "Active",
    },
  });
  planIds.push(row.id);
  return row;
}

type DraftInput = {
  driverId: string;
  periodStart: string;
  periodEnd: string;
  adjustments?: Array<{
    kind: "deduction" | "advance";
    label: string;
    amountCents: number;
  }>;
};

/** Production requires every persisted Draft to carry the exact server preview
 * basis + digest. Keep that handshake in these API-level race tests so the
 * concurrency assertions begin from a legitimate, immutable proposal. */
async function createDraftFromPreview(
  request: APIRequestContext,
  input: DraftInput
): Promise<APIResponse> {
  const previewResponse = await request.post("/api/settlements", {
    data: { ...input, preview: true },
  });
  expect(previewResponse.status(), await previewResponse.text()).toBe(200);
  const preview = (await previewResponse.json()) as {
    eligibilityBasis: "deliveryDate" | "pickupDate";
    previewDigest: string;
  };
  expect(preview.eligibilityBasis).toMatch(/^(deliveryDate|pickupDate)$/);
  expect(preview.previewDigest).toMatch(/^v1:[a-f0-9]{64}$/);

  return request.post("/api/settlements", {
    data: {
      ...input,
      preview: false,
      expectedEligibilityBasis: preview.eligibilityBasis,
      expectedPreviewDigest: preview.previewDigest,
    },
  });
}

async function draft(request: APIRequestContext, driverId: string) {
  const res = await createDraftFromPreview(request, { driverId, ...period() });
  expect(res.status(), await res.text()).toBe(200);
  const row = await res.json();
  settlementIds.push(row.id);
  return row;
}

function finalize(request: APIRequestContext, id: string) {
  return request.patch("/api/settlements", { data: { id, status: "Finalized" } });
}

test.describe("Settlement races (audit #7 / #14)", () => {
  test("void reverses a plan draw: appliedCents restored, plan REOPENED, loads released", async ({ request }) => {
    const driver = await mkDriver("void-reversal");
    const load = await mkDeliveredLoad(driver.id, "VOID");
    const plan = await mkPlan(driver.id, 5_000, 1); // one $50 installment → completes on finalize

    const d = await draft(request, driver.id);
    const fin = await finalize(request, d.id);
    expect(fin.status(), await fin.text()).toBe(200);

    // Finalize drew the full plan (Completed) and claimed the load.
    const planAfterFin = await db().deductionPlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(planAfterFin.appliedCents).toBe(5_000);
    expect(planAfterFin.status).toBe("Completed");
    const loadAfterFin = await db().load.findUniqueOrThrow({ where: { id: load.id } });
    expect(loadAfterFin.settledOnSettlementId).toBe(d.id);
    expect((await fin.json()).statementNumber).toBe(1);

    // Void: reversal must restore the draw, reopen the plan, release the load.
    const voided = await request.patch("/api/settlements", {
      data: { id: d.id, status: "Voided", voidReason: "e2e reversal check" },
    });
    expect(voided.status(), await voided.text()).toBe(200);
    const planAfterVoid = await db().deductionPlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(planAfterVoid.appliedCents).toBe(0);
    expect(planAfterVoid.status).toBe("Active");
    const loadAfterVoid = await db().load.findUniqueOrThrow({ where: { id: load.id } });
    expect(loadAfterVoid.settledOnSettlementId).toBeNull();
    const row = await db().settlement.findUniqueOrThrow({ where: { id: d.id } });
    expect(row.status).toBe("Voided");
    expect(row.voidedAt).not.toBeNull();
  });

  test("a load already settled elsewhere 409s the finalize (sequential claim guard)", async ({ request }) => {
    const driverA = await mkDriver("claim-A");
    const driverB = await mkDriver("claim-B");
    const load = await mkDeliveredLoad(driverA.id, "CLAIM");

    // Draft A holds the load as driver A's. Reassign the load to driver B and
    // draft B — B's assembly pulls it too (still unsettled). Claim happens at
    // FINALIZE, so both drafts legitimately hold the same load line.
    const dA = await draft(request, driverA.id);
    await db().load.update({ where: { id: load.id }, data: { driverId: driverB.id } });
    const dB = await draft(request, driverB.id);

    const finA = await finalize(request, dA.id);
    expect(finA.status(), await finA.text()).toBe(200);

    const finB = await finalize(request, dB.id);
    expect(finB.status()).toBe(409);
    expect((await finB.json()).error).toMatch(/already settled/i);

    // The load stays settled on A; B stays un-finalized.
    const after = await db().load.findUniqueOrThrow({ where: { id: load.id } });
    expect(after.settledOnSettlementId).toBe(dA.id);
    const rowB = await db().settlement.findUniqueOrThrow({ where: { id: dB.id } });
    expect(rowB.status).toBe("Draft");
  });

  test("CONCURRENT cross-driver finalize of the same load settles it exactly once (atomic claim)", async ({ request }) => {
    const driverA = await mkDriver("xclaim-A");
    const driverB = await mkDriver("xclaim-B");
    const load = await mkDeliveredLoad(driverA.id, "XCLAIM");
    const dA = await draft(request, driverA.id);
    await db().load.update({ where: { id: load.id }, data: { driverId: driverB.id } });
    const dB = await draft(request, driverB.id);

    // Both finalizes in flight at once. Different Settlement AND Driver rows —
    // neither row lock serializes these two; only the ATOMIC claim (the
    // settledOnSettlementId:null condition on the stamp) decides a winner. The
    // loser's count shortfall throws inside its tx (full rollback) and maps to
    // the claimed-409. Sequential interleaving also yields [200,409] via the
    // pre-check, so this assertion is deterministic either way.
    const [rA, rB] = await Promise.all([finalize(request, dA.id), finalize(request, dB.id)]);
    expect([rA.status(), rB.status()].sort()).toEqual([200, 409]);

    // MONEY INVARIANT: the load is settled on exactly the winner's statement;
    // the loser's statement stays an un-finalized Draft (nothing half-applied).
    const winnerId = rA.status() === 200 ? dA.id : dB.id;
    const loserId = rA.status() === 200 ? dB.id : dA.id;
    const after = await db().load.findUniqueOrThrow({ where: { id: load.id } });
    expect(after.settledOnSettlementId).toBe(winnerId);
    const loser = await db().settlement.findUniqueOrThrow({ where: { id: loserId } });
    expect(loser.status).toBe("Draft");
    expect(loser.statementNumber).toBeNull();
  });

  test("a stale plan draw 409s the finalize with zero partial writes", async ({ request }) => {
    const driver = await mkDriver("stale-draw");
    const plan = await mkPlan(driver.id, 10_000, 2); // $50 per installment

    const d = await draft(request, driver.id); // draws installment computed at appliedCents=0
    // The plan advances after assembly (another statement / manual edit):
    // 7500 + the draft's 5000 draw would overshoot the 10000 total.
    await db().deductionPlan.update({ where: { id: plan.id }, data: { appliedCents: 7_500 } });

    const fin = await finalize(request, d.id);
    expect(fin.status()).toBe(409);
    expect((await fin.json()).error).toMatch(/stale/i);

    // ZERO partial writes: plan untouched, statement still Draft, no number.
    const planAfter = await db().deductionPlan.findUniqueOrThrow({ where: { id: plan.id } });
    expect(planAfter.appliedCents).toBe(7_500);
    const row = await db().settlement.findUniqueOrThrow({ where: { id: d.id } });
    expect(row.status).toBe("Draft");
    expect(row.statementNumber).toBeNull();
  });

  test("AUDIT #14: concurrent double-finalize of a deductions-only draft draws the plan exactly once", async ({ request }) => {
    const driver = await mkDriver("double-finalize");
    const plan = await mkPlan(driver.id, 10_000, 2); // $50 per installment

    const d = await draft(request, driver.id); // deductions-only: no loads exist for this driver

    // Two finalizes in flight at once (two tabs / a retried request). The
    // Settlement row lock serializes them; the loser must re-read Finalized and
    // no-op. Response shapes may legitimately vary ((200,200-noop) — the loser's
    // same-state PATCH is idempotent by design) so assert the MONEY INVARIANT,
    // not the status codes: exactly ONE installment drawn, ONE number assigned.
    const [r1, r2] = await Promise.all([finalize(request, d.id), finalize(request, d.id)]);
    expect([r1.status(), r2.status()].filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);

    const planAfter = await db().deductionPlan.findUniqueOrThrow({ where: { id: plan.id } });
    // Pre-fix this read 10_000 (both callers applied the same installment) and
    // the statement got re-numbered. THE assertion of audit #14.
    expect(planAfter.appliedCents).toBe(5_000);
    expect(planAfter.status).toBe("Active");
    const row = await db().settlement.findUniqueOrThrow({ where: { id: d.id } });
    expect(row.status).toBe("Finalized");
    expect(row.statementNumber).toBe(1);
  });

  test("concurrent chronological finalizes serialize carry-forward without double-paying debt", async ({ request }) => {
    const driver = await mkDriver("carry-forward");
    await mkDeliveredLoad(driver.id, "CARRY");
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const past = await createDraftFromPreview(request, {
      driverId: driver.id,
      periodStart: day(-20),
      periodEnd: day(-14),
      adjustments: [{ kind: "deduction", label: `${RUN} prior debt`, amountCents: 5_000 }],
    });
    expect(past.status(), await past.text()).toBe(200);
    const pastDraft = await past.json();
    settlementIds.push(pastDraft.id);
    const future = await createDraftFromPreview(request, {
      driverId: driver.id,
      periodStart: day(-3),
      periodEnd: day(3),
    });
    expect(future.status(), await future.text()).toBe(200);
    const futureDraft = await future.json();
    settlementIds.push(futureDraft.id);

    const [pastFinalize, futureFinalize] = await Promise.all([
      finalize(request, pastDraft.id),
      finalize(request, futureDraft.id),
    ]);
    expect(pastFinalize.status(), await pastFinalize.text()).toBe(200);
    if (futureFinalize.status() === 409) {
      expect((await futureFinalize.json()).error).toMatch(/Finalize or void the earlier Draft/i);
      const retry = await finalize(request, futureDraft.id);
      expect(retry.status(), await retry.text()).toBe(200);
    } else {
      // Past acquired the Driver lock first; future waited, then saw the newly
      // finalized closing balance and completed in the same concurrent wave.
      expect(futureFinalize.status(), await futureFinalize.text()).toBe(200);
    }

    const [pastRow, futureRow] = await Promise.all([
      db().settlement.findUniqueOrThrow({ where: { id: pastDraft.id } }),
      db().settlement.findUniqueOrThrow({ where: { id: futureDraft.id } }),
    ]);
    expect(pastRow).toMatchObject({
      openingBalanceCents: 0,
      closingBalanceCents: -5_000,
      payoutCents: 0,
      ledgerVersion: 1,
    });
    expect(futureRow).toMatchObject({
      openingBalanceCents: -5_000,
      closingBalanceCents: 0,
      payoutCents: 65_000,
      ledgerVersion: 1,
    });
  });
});
