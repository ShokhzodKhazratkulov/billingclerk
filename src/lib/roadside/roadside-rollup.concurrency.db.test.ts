import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { seedDriver, seedInspection, seedOrg, teardownOrg } from "../../../tests/helpers/roadside-db";

vi.mock("server-only", () => ({}));

import { addViolation } from "@/lib/roadside/write";

/**
 * C-7 / C-57 companion (ARCH-SPEC-tree2 §8.8; the
 * compliance-supersede.concurrency.db.test.ts two-shape pattern).
 *
 * Case 1 (PROBABILISTIC, titled honestly): two real transactions adding a
 * 30000 and a 20000 violation to the same inspection with Promise.all →
 * both ok, rollup 50000, exactly 2 rows, no 40P01.
 *
 * Case 2 (DETERMINISTIC — the MEASURED correction of refute F3): a raw pg
 * Tx A INSERTs a 30000 violation and holds WITHOUT any explicit row lock —
 * what it holds is only the FK check's implicit FOR KEY SHARE on the parent
 * inspection row (the shape of a second, lock-late writer or a backfill
 * script mid-transaction). The real addViolation (Tx B, 20000) is started.
 * Lock-FIRST: B's `SELECT … FOR UPDATE` CONFLICTS with KEY SHARE, so B is
 * still unsettled at 750 ms and, after A commits, B's findMany includes A's
 * row → 50000. Lock-LATE: B's own INSERT (KEY SHARE) and its rollup UPDATE
 * (FOR NO KEY UPDATE) are both COMPATIBLE with A's KEY SHARE, so B never
 * waits, its findMany never sees A's uncommitted row, and it commits 20000
 * BEFORE A — a real lost update; both assertions go red.
 *
 * Case 3 (serialisation behind an explicit FOR UPDATE holder — the shape
 * §8.8 originally specified, kept and titled honestly): Tx A holds the
 * inspection FOR UPDATE and inserts 30000. MEASURED (Iron Law, receipt B9):
 * this case CANNOT distinguish lock order — B's violation INSERT needs FOR
 * KEY SHARE on the parent, which conflicts with A's FOR UPDATE, so B blocks
 * before its findMany wherever lockInspection sits (the same FK-lock masking
 * compliance-supersede.concurrency.db.test.ts records for its case 3). It
 * still proves the writer serialises behind an explicit holder and settles
 * only after A's COMMIT.
 *
 * Falsified (receipt B9′) by deleting the lock, or moving it BELOW the
 * findMany (the receipt's edit put create + findMany before the lock) →
 * case 2 reads 20000 → red; case 3 stays green — recorded. A lock merely
 * below the create but still above the findMany does NOT change what this
 * case reads — that ordering is roadside-lock-order.test.ts's job (panel
 * L2-F2).
 */
const databaseUrl = process.env.DATABASE_URL;
const RUN = `rrc-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const INSPECTION_1 = `insp1-${RUN}`;
const INSPECTION_2 = `insp2-${RUN}`;
const INSPECTION_3 = `insp3-${RUN}`;

const VIOLATION = { section: "393.75(a)(1)", code: null, description: "Tire tread depth", outOfService: false, unitType: "Truck" as const, correctedAt: null, correctionNote: null };

describe.skipIf(!databaseUrl)("addViolation concurrency (C-57 companion, §8.8)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await seedOrg(pool, ORG_ID, `RRC ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER_ID, `Driver ${RUN}`);
    await seedInspection(pool, { id: INSPECTION_1, orgId: ORG_ID, reportNumber: `C1-${RUN}`, driverId: DRIVER_ID });
    await seedInspection(pool, { id: INSPECTION_2, orgId: ORG_ID, reportNumber: `C2-${RUN}`, driverId: DRIVER_ID });
    await seedInspection(pool, { id: INSPECTION_3, orgId: ORG_ID, reportNumber: `C3-${RUN}`, driverId: DRIVER_ID });
  });
  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await prisma.$disconnect();
    await pool.end();
  });

  const runAdd = (inspectionId: string, fineCents: number) =>
    prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
        return addViolation(tx, ORG_ID, inspectionId, { ...VIOLATION, fineCents });
      },
      { timeout: 30_000 }
    );

  it("case 1 (probabilistic): two concurrent adds both succeed, rollup 50000, exactly 2 rows, no deadlock", async () => {
    const [r1, r2] = await Promise.all([runAdd(INSPECTION_1, 30000), runAdd(INSPECTION_1, 20000)]);
    expect(r1.ok, JSON.stringify(r1)).toBe(true);
    expect(r2.ok, JSON.stringify(r2)).toBe(true);
    const row = await pool.query<{ totalFineCents: number }>(`SELECT "totalFineCents" FROM "RoadsideInspection" WHERE id = $1`, [INSPECTION_1]);
    expect(row.rows[0].totalFineCents).toBe(50000);
    const n = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "RoadsideViolation" WHERE "inspectionId" = $1`, [INSPECTION_1]);
    expect(n.rows[0].n).toBe(2);
  }, 60_000);

  /** Tx A: raw client, BEGIN + set_config + (optional FOR UPDATE) + one
   *  30000 violation INSERT, held open. Returns the client to COMMIT. */
  async function holdA(inspectionId: string, explicitForUpdate: boolean) {
    const a = await pool.connect();
    await a.query("BEGIN");
    await a.query(`SELECT set_config('app.current_org', $1, true)`, [ORG_ID]);
    if (explicitForUpdate) {
      await a.query(`SELECT * FROM "RoadsideInspection" WHERE "orgId" = $1 AND id = $2 FOR UPDATE`, [ORG_ID, inspectionId]);
    }
    await a.query(
      `INSERT INTO "RoadsideViolation" ("id","orgId","inspectionId","section","description","outOfService","unitType","fineCents","updatedAt")
       VALUES ($1,$2,$3,'392.2','Speeding',false,'Driver',30000,now())`,
      [`vA-${inspectionId}`, ORG_ID, inspectionId]
    );
    return a;
  }

  async function raceB(inspectionId: string, a: pg.PoolClient) {
    let settled = false;
    let bSettledAt = 0;
    const b = runAdd(inspectionId, 20000).then((r) => { settled = true; bSettledAt = Date.now(); return r; });
    await new Promise((r) => setTimeout(r, 750));
    const settledEarly = settled;
    await a.query("COMMIT");
    const committedAt = Date.now();
    a.release();
    const rb = await b;
    return { settledEarly, bSettledAt, committedAt, rb };
  }

  it("case 2 (DETERMINISTIC, lock-ORDER proof): A holds only the FK's KEY SHARE (an uncommitted violation INSERT, no FOR UPDATE) — lock-FIRST B waits on it and recomputes 50000; lock-late B would commit 20000 before A (a lost update)", async () => {
    const a = await holdA(INSPECTION_2, false);
    const { settledEarly, bSettledAt, committedAt, rb } = await raceB(INSPECTION_2, a);
    expect(settledEarly, "lock-first: B's FOR UPDATE must be BLOCKED by A's KEY SHARE").toBe(false);
    expect(bSettledAt, "B must not settle before A's COMMIT").toBeGreaterThanOrEqual(committedAt);
    expect(rb.ok, JSON.stringify(rb)).toBe(true);
    if (!rb.ok) throw new Error("unreachable");
    expect(rb.inspection.totalFineCents).toBe(50000);
    const row = await pool.query<{ totalFineCents: number }>(`SELECT "totalFineCents" FROM "RoadsideInspection" WHERE id = $1`, [INSPECTION_2]);
    expect(row.rows[0].totalFineCents).toBe(50000);
  }, 60_000);

  it("case 3 (serialisation behind an explicit FOR UPDATE holder — cannot distinguish lock order, see header): B settles only after A's COMMIT and reads 50000", async () => {
    const a = await holdA(INSPECTION_3, true);
    const { settledEarly, bSettledAt, committedAt, rb } = await raceB(INSPECTION_3, a);
    expect(settledEarly, "writer B must be BLOCKED while A holds the inspection row").toBe(false);
    expect(bSettledAt, "B must not settle before A's COMMIT").toBeGreaterThanOrEqual(committedAt);
    expect(rb.ok, JSON.stringify(rb)).toBe(true);
    if (!rb.ok) throw new Error("unreachable");
    expect(rb.inspection.totalFineCents).toBe(50000);
  }, 60_000);
});
