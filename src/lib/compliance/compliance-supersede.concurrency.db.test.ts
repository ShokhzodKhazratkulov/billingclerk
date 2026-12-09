import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";

vi.mock("server-only", () => ({}));

import { upsertSlotAndVersion } from "@/lib/compliance/write";

/**
 * §8.11 companion (optional but recommended) — REAL two-transaction
 * interleaving proving the lock order compliance-lock-order.test.ts asserts
 * structurally actually SERIALIZES two concurrent writers, rather than
 * deadlocking. Modeled on trip-cod-lock-order.concurrency.db.test.ts.
 *
 * Two concurrent `upsertSlotAndVersion` calls for the SAME (driver, category)
 * meet at STEP 4's slot `FOR UPDATE` and serialize there — the second caller
 * blocks holding NO version-row lock while it waits, so there is no cycle for
 * Postgres to break with a 40P01. Both calls succeed; the slot is created
 * exactly once (ON CONFLICT DO NOTHING); exactly one version ends up current.
 *
 * G2/L5-F2: the ORIGINAL case above is PROBABILISTIC — two `$transaction`
 * promises are fired and awaited with `Promise.all`, but nothing forces
 * callTwo to still be AT the slot lock while callOne holds it; on a fast
 * pooled connection the two can simply run sequentially and the test proves
 * nothing about serialization. The second case below is a REAL interleaving
 * test: a raw `pg` client (Tx A) takes the slot row via a speculative INSERT
 * and deliberately does NOT commit; the real writer (Tx B) MUST still be
 * unsettled 750ms later (asserted directly, not inferred from timing); only
 * after Tx A commits does B proceed, supersede A's version, and land as the
 * sole current version.
 */
const databaseUrl = process.env.DATABASE_URL;
const run = `compliance_concurrency_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;

describe.skipIf(!databaseUrl)("upsertSlotAndVersion concurrency (C-57 companion)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.organization.create({ data: { id: orgId, name: orgId } });
      await tx.driver.create({ data: { id: driverId, orgId, name: "Concurrency Driver" } });
    });
  });

  afterAll(async () => {
    // Fixture discipline (G2): this suite previously left its Organization/
    // Driver/slot rows behind with no cleanup, unlike its sibling db tests —
    // scoped run-prefixed ids only, never a broad DELETE.
    await pool?.query(`DELETE FROM "ComplianceDocVersion" WHERE "orgId" = $1`, [orgId]);
    await pool?.query(`DELETE FROM "ComplianceDoc" WHERE "orgId" = $1`, [orgId]);
    await pool?.query(`DELETE FROM "Driver" WHERE "orgId" = $1`, [orgId]);
    await pool?.query(`DELETE FROM "Organization" WHERE id = $1`, [orgId]);
    await prisma?.$disconnect();
    await pool?.end();
  });

  it("two concurrent uploads for the same (driver, category) produce exactly ONE slot, exactly ONE current version, and NO deadlock", async () => {
    const callOne = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
        return upsertSlotAndVersion(tx, orgId, {
          subject: { type: "Driver", id: driverId },
          category: "CDL",
          fields: { expiresOn: "2027-01-01" },
          fileKey: null,
          recordedByEmail: null,
        });
      },
      { timeout: 30_000 }
    );

    const callTwo = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
        return upsertSlotAndVersion(tx, orgId, {
          subject: { type: "Driver", id: driverId },
          category: "CDL",
          fields: { expiresOn: "2027-06-01" },
          fileKey: null,
          recordedByEmail: null,
        });
      },
      { timeout: 30_000 }
    );

    const [r1, r2] = await Promise.all([callOne, callTwo]);
    expect(r1.ok, JSON.stringify(r1)).toBe(true);
    expect(r2.ok, JSON.stringify(r2)).toBe(true);
    if (!r1.ok || !r2.ok) throw new Error("unreachable — both must be ok");

    expect(r1.doc.id).toBe(r2.doc.id); // exactly one slot, not two

    const slotCount = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "ComplianceDoc" WHERE "orgId" = $1 AND "driverId" = $2 AND category = 'CDL'`,
      [orgId, driverId]
    );
    expect(slotCount.rows[0].n).toBe(1);

    const currentCount = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "ComplianceDocVersion"
        WHERE "orgId" = $1 AND "docId" = $2 AND "supersededAt" IS NULL`,
      [orgId, r1.doc.id]
    );
    expect(currentCount.rows[0].n).toBe(1); // exactly one CURRENT version, never two
  }, 60_000);

  it("a second writer BLOCKS on the slot's partial-unique index while a fresh speculative insert is in flight — slot PARTIAL-UNIQUE serialisation (retitled per R2-6/test-honesty F3: NOT proof of FOR UPDATE alone — see the honest mechanism note on the next test)", async () => {
    // Tx A: raw client, holds the slot row lock, does not commit.
    const a = await pool.connect();
    await a.query("BEGIN");
    await a.query(`SELECT set_config('app.current_org', $1, true)`, [orgId]);
    const slotId = `${run}_slotA_${randomUUID().slice(0, 8)}`;
    await a.query(
      `INSERT INTO "ComplianceDoc"
         ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Document','MedicalCard',now())`,
      [slotId, orgId, driverId]
    );

    // Tx B: the real writer. MUST block on A's speculative insert / row lock.
    let settled = false;
    let bSettledAt = 0;
    const b = prisma
      .$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
          return upsertSlotAndVersion(tx, orgId, {
            subject: { type: "Driver", id: driverId },
            category: "MedicalCard",
            fields: { expiresOn: "2027-03-01" },
            fileKey: null,
            recordedByEmail: null,
          });
        },
        { timeout: 30_000 }
      )
      .then((r) => {
        settled = true;
        bSettledAt = Date.now();
        return r;
      });

    await new Promise((r) => setTimeout(r, 750));
    expect(settled, "writer B must be BLOCKED while A holds the slot").toBe(false);

    const versionId = `${run}_verA_${randomUUID().slice(0, 8)}`;
    await a.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,'Document', TIMESTAMP '2027-01-01')`,
      [versionId, orgId, slotId]
    );
    await a.query("COMMIT");
    const committedAt = Date.now();
    a.release();

    const rb = await b;
    // R2-6/test-honesty F3: an ORDERING proof, not a timing-only one — holds
    // regardless of pool latency, unlike "settled was false 750ms in".
    expect(bSettledAt, "writer B must not settle before A's COMMIT").toBeGreaterThanOrEqual(committedAt);
    expect(rb.ok, JSON.stringify(rb)).toBe(true);
    const cur = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "ComplianceDocVersion"
        WHERE "orgId" = $1 AND "docId" = $2 AND "supersededAt" IS NULL`,
      [orgId, slotId]
    );
    expect(cur.rows[0].n).toBe(1); // B superseded A's version, did not duplicate it
    const aVersion = await pool.query<{ supersededAt: Date | null }>(
      `SELECT "supersededAt" FROM "ComplianceDocVersion" WHERE id = $1`,
      [versionId]
    );
    expect(aVersion.rows[0].supersededAt, "B must have superseded A's own version row").not.toBeNull();
  }, 60_000);

  it("a second writer BLOCKS on an ALREADY-COMMITTED slot held by an in-flight writer, whichever mechanism does it", async () => {
    // MEASURED FINDING (Iron Law — not theorized): deleting `FOR UPDATE` from
    // write.ts STEP 4 was tried against BOTH this scenario and the
    // fresh-slot scenario above, and NEITHER test reddened. Two independent
    // Postgres mechanisms already provide the same serialization the app-
    // level clause states as intent:
    //   (1) fresh slot: the plain INSERT itself blocks on an uncommitted
    //       conflicting tuple in the partial unique index — this is a
    //       property of ANY insert into a unique index under MVCC, not
    //       specific to ON CONFLICT DO NOTHING or to FOR UPDATE.
    //   (2) existing slot: STEP 6's `complianceDocVersion.create` inserts a
    //       CHILD row whose FK (ComplianceDocVersion_orgId_docId_docClass_
    //       fkey) references the ComplianceDoc row this test holds via raw
    //       FOR UPDATE — Postgres's FK enforcement acquires an implicit
    //       FOR KEY SHARE lock on the referenced parent row, which conflicts
    //       with (and therefore waits on) another session's FOR UPDATE on
    //       that same row, regardless of whether write.ts's OWN SELECT asks
    //       for FOR UPDATE or not.
    // The explicit `FOR UPDATE` is still correct, intentional, load-bearing
    // documentation of the lock order (and the ONLY thing standing between
    // the two writers if a future change ever weakens the FK or the
    // uniqueness constraint) — but by direct measurement it is not, today,
    // the SOLE mechanism this specific test can prove. Recorded honestly in
    // FALSIFICATION-RECEIPTS.md rather than a fabricated red/green pair.
    const preExistingSlotId = `${run}_existing_slot_${randomUUID().slice(0, 8)}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc"
         ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Document','Insurance',now())`,
      [preExistingSlotId, orgId, driverId]
    );
    await pool.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,'Document', TIMESTAMP '2026-06-01')`,
      [`${run}_existing_v0_${randomUUID().slice(0, 8)}`, orgId, preExistingSlotId]
    );

    // Tx A: raw client, locks the EXISTING committed slot row, does not commit.
    const a = await pool.connect();
    await a.query("BEGIN");
    await a.query(`SELECT set_config('app.current_org', $1, true)`, [orgId]);
    await a.query(`SELECT * FROM "ComplianceDoc" WHERE id = $1 FOR UPDATE`, [preExistingSlotId]);

    let settled = false;
    let bSettledAt = 0;
    const b = prisma
      .$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
          return upsertSlotAndVersion(tx, orgId, {
            subject: { type: "Driver", id: driverId },
            category: "Insurance",
            fields: { expiresOn: "2027-09-01" },
            fileKey: null,
            recordedByEmail: null,
          });
        },
        { timeout: 30_000 }
      )
      .then((r) => {
        settled = true;
        bSettledAt = Date.now();
        return r;
      });

    await new Promise((r) => setTimeout(r, 750));
    expect(settled, "writer B must be BLOCKED by A's lock on the already-committed slot").toBe(false);

    await a.query("COMMIT");
    const committedAt = Date.now();
    a.release();

    const rb = await b;
    // R2-6/test-honesty F3: ordering proof, not timing-only.
    expect(bSettledAt, "writer B must not settle before A's COMMIT").toBeGreaterThanOrEqual(committedAt);
    expect(rb.ok, JSON.stringify(rb)).toBe(true);
    const cur = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "ComplianceDocVersion"
        WHERE "orgId" = $1 AND "docId" = $2 AND "supersededAt" IS NULL`,
      [orgId, preExistingSlotId]
    );
    expect(cur.rows[0].n).toBe(1);
  }, 60_000);

  it("the TRUE supersede race: a second writer, arriving after the first has both superseded the outgoing version AND inserted a new (uncommitted) current one, still resolves to exactly ONE current version (R2-6/test-honesty F3)", async () => {
    // The prior two cases prove serialisation but neither can see FOR UPDATE
    // removed (case 2 reddens only if the partial unique is dropped; case 3
    // only if the docClass FK is dropped — see the honest mechanism note
    // above). This case puts a REAL supersede-then-insert pair inside Tx A
    // before B ever runs, which is what actually exercises write.ts STEP 5's
    // "read a fresh snapshot AFTER the slot lock returns" property: without
    // FOR UPDATE, B's own updateMany locks on v0 (now superseded, invisible
    // under EvalPlanQual re-check), v1 is invisible to B's pre-lock snapshot,
    // and B's create then collides with v1 on ComplianceDocVersion_doc_
    // current_key — the real production race (two dispatchers uploading the
        // same category at once, one already mid-supersede).
    const existingSlotId = `${run}_true_race_slot_${randomUUID().slice(0, 8)}`;
    const v0Id = `${run}_true_race_v0_${randomUUID().slice(0, 8)}`;
    await pool.query(
      // category 'Other' MUST match writer B's own upsertSlotAndVersion call
      // below (category: "Other") so B's STEP 4 resolves to THIS SAME slot —
      // that correspondence IS the race this test proves. docClass 'Filing'
      // (not 'Document'): SAF-3/FLT-1 widened the catalog and moved
      // Driver/Other to docClass 'Filing' (dates stay LEGAL on a Filing,
      // catalog.ts's own COMPLIANCE_DOC_CLASSES comment, so the expiresOn
      // values below are still meaningful).
      `INSERT INTO "ComplianceDoc"
         ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Filing','Other',now())`,
      [existingSlotId, orgId, driverId]
    );
    await pool.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,'Filing', TIMESTAMP '2026-06-01')`,
      [v0Id, orgId, existingSlotId]
    );

    // Tx A: raw client. Locks the slot, supersedes v0, inserts v1 — all
    // uncommitted — exactly the sequence write.ts's own STEP 4-6 performs.
    const a = await pool.connect();
    await a.query("BEGIN");
    await a.query(`SELECT set_config('app.current_org', $1, true)`, [orgId]);
    await a.query(`SELECT * FROM "ComplianceDoc" WHERE id = $1 FOR UPDATE`, [existingSlotId]);
    await a.query(`UPDATE "ComplianceDocVersion" SET "supersededAt" = now() WHERE id = $1`, [v0Id]);
    const v1Id = `${run}_true_race_v1_${randomUUID().slice(0, 8)}`;
    await a.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,'Filing', TIMESTAMP '2026-12-01')`,
      [v1Id, orgId, existingSlotId]
    );

    let settled = false;
    let bSettledAt = 0;
    const b = prisma
      .$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
          return upsertSlotAndVersion(tx, orgId, {
            subject: { type: "Driver", id: driverId },
            category: "Other",
            fields: { expiresOn: "2027-12-01" },
            fileKey: null,
            recordedByEmail: null,
          });
        },
        { timeout: 30_000 }
      )
      .then((r) => {
        settled = true;
        bSettledAt = Date.now();
        return r;
      });

    await new Promise((r) => setTimeout(r, 750));
    expect(settled, "writer B must be BLOCKED while A's supersede+insert is uncommitted").toBe(false);

    await a.query("COMMIT");
    const committedAt = Date.now();
    a.release();

    const rb = await b;
    expect(bSettledAt, "writer B must not settle before A's COMMIT").toBeGreaterThanOrEqual(committedAt);
    expect(rb.ok, JSON.stringify(rb)).toBe(true);
    if (!rb.ok) throw new Error("unreachable — asserted ok above");

    const cur = await pool.query<{ id: string }>(
      `SELECT id FROM "ComplianceDocVersion"
        WHERE "orgId" = $1 AND "docId" = $2 AND "supersededAt" IS NULL`,
      [orgId, existingSlotId]
    );
    expect(cur.rows).toHaveLength(1); // exactly one current version, never two
    expect(cur.rows[0].id).toBe(rb.version.id); // and it is B's own new version

    const v1After = await pool.query<{ supersededAt: Date | null }>(
      `SELECT "supersededAt" FROM "ComplianceDocVersion" WHERE id = $1`,
      [v1Id]
    );
    expect(v1After.rows[0].supersededAt, "B must have superseded A's v1, not collided with it").not.toBeNull();
  }, 60_000);
});
