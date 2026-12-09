import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { inspectionRow, seedDriver, seedInspection, seedOrg, seedTrip, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * C-28 LIVE delete (ARCH-SPEC-tree2 §8.10): the trip FK is the PostgreSQL 15
 * COLUMN-LIST `ON DELETE SET NULL ("tripId")`. Deleting the Trip succeeds and
 * clears ONLY the pointer — orgId (NOT NULL) is untouched. With Prisma's
 * bare form the same DELETE raises 23502 (the composite key nulls orgId).
 * loadId is asserted at the catalog in rls-ddl-roadside.test.ts
 * (confdelsetcols) because a raw Load insert trips the P6 mirror triggers.
 *
 * Falsified by re-creating the FK in the bare form on the fork → the DELETE
 * raises 23502 → red.
 */
const URL = process.env.DATABASE_URL;
const RUN = `rtsn-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const TRIP_ID = `trip-${RUN}`;
const INSPECTION_ID = `insp-${RUN}`;

describe.skipIf(!URL)("roadside tripId — column-list SET NULL, live (C-28, §8.10)", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 2 });
    await seedOrg(pool, ORG_ID, `RTSN ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER_ID, `Driver ${RUN}`);
    await seedTrip(pool, ORG_ID, TRIP_ID, `T-${RUN}`);
    await seedInspection(pool, { id: INSPECTION_ID, orgId: ORG_ID, reportNumber: `R-${RUN}`, driverId: DRIVER_ID, tripId: TRIP_ID });
  });
  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await pool.end();
  });

  it("deleting the Trip succeeds; the inspection survives with tripId NULL and orgId unchanged", async () => {
    expect((await inspectionRow(pool, INSPECTION_ID))!.tripId).toBe(TRIP_ID);
    await expect(pool.query(`DELETE FROM "Trip" WHERE id = $1`, [TRIP_ID])).resolves.toMatchObject({ rowCount: 1 });
    const row = await inspectionRow(pool, INSPECTION_ID);
    expect(row).not.toBeNull();
    expect(row!.tripId).toBeNull();
    expect(row!.orgId).toBe(ORG_ID);
  });
});
