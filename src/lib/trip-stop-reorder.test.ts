import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * The trip-stop reorder ruling, and the composite-FK defenses, proved against a
 * REAL Postgres. A mocked unit test cannot observe either class.
 *
 * WHY THIS FILE EXISTS
 *
 * `TripStop_orgId_tripId_sequence_key` is an IMMEDIATE, NON-DEFERRABLE unique
 * index — that is all Prisma's `@@unique` can emit. Postgres checks it row by
 * row MID-STATEMENT, so the natural reorder
 *
 *     UPDATE "TripStop" SET sequence = sequence + 1 WHERE sequence >= 2
 *
 * raises 23505 on the FIRST non-append reorder, even though the statement's END
 * state is perfectly unique. The repo's only other positional writer sidesteps
 * this by never shifting (src/lib/p6/vehicle-writer.ts:208-218); the trip
 * builder cannot, because a dispatcher dragging a stop to the top is the whole
 * feature.
 *
 * The sanctioned shape is two-phase park-then-write, and test 2 is the proof it
 * works for a FULL reversal — the worst case, where every row changes.
 *
 * Test 1 is the falsification. It exists so that if someone later "simplifies"
 * the reorder back to the natural shift, or makes the unique DEFERRABLE, this
 * test tells them exactly which assumption they broke. A guard nobody has seen
 * fail is a guard nobody knows works.
 *
 * Tests 3-5 prove the composite FKs are STRUCTURAL, not validated. PostgreSQL
 * referential-integrity checks ALWAYS run with row security disabled, so a
 * single-column FK is satisfiable across tenants: the insert succeeds, RLS then
 * hides the parent on read, and the corruption is silent. Carrying "orgId" and
 * "tripId" in the FK is what makes "this stop belongs to this trip in this org"
 * impossible to violate rather than merely checked.
 *
 * GATING: DATABASE_URL alone. This suite runs as the OWNER and is about
 * constraint mechanics, not policy filtering — rls-behavior-trips.test.ts owns
 * the two-role proof. Gating it on an app role it never opens would silently
 * skip it in every owner-only environment.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

const RUN = `reorder_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}_org`;
const TRIP = `${RUN}_trip`;
const OTHER_TRIP = `${RUN}_trip2`;
const ORDER = `${RUN}_order`;
const LOAD = `${RUN}_load`;
const OTHER_LOAD = `${RUN}_load2`;
const VEHICLE = `${RUN}_veh`;
const TRIP_LOAD = `${RUN}_tl`;

const stopId = (n: number) => `${RUN}_stop_${n}`;

/** Postgres SQLSTATE for unique_violation. */
const UNIQUE_VIOLATION = "23505";
/** Postgres SQLSTATE for foreign_key_violation. */
const FK_VIOLATION = "23503";
/** Postgres SQLSTATE for check_violation. */
const CHECK_VIOLATION = "23514";

describe.skipIf(!OWNER_URL)("trip-stop-reorder and composite FK structure", () => {
  let db: pg.Client;

  /** Current stop ids in sequence order — the assertion target for a reorder. */
  async function orderedStopIds(): Promise<string[]> {
    const { rows } = await db.query<{ id: string }>(
      `SELECT "id" FROM "TripStop" WHERE "orgId" = $1 AND "tripId" = $2 ORDER BY "sequence"`,
      [ORG, TRIP]
    );
    return rows.map((r) => r.id);
  }

  /** Reset the six stops to 1..6 between tests so each starts from a known state. */
  async function resetStops(): Promise<void> {
    await db.query("BEGIN");
    await db.query(
      `UPDATE "TripStop" SET "sequence" = "sequence" + 1000000 WHERE "orgId" = $1 AND "tripId" = $2`,
      [ORG, TRIP]
    );
    for (let n = 1; n <= 6; n++) {
      await db.query(`UPDATE "TripStop" SET "sequence" = $1 WHERE "orgId" = $2 AND "id" = $3`, [
        n,
        ORG,
        stopId(n),
      ]);
    }
    await db.query("COMMIT");
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: OWNER_URL });
    await db.connect();
    // FORCE ROW LEVEL SECURITY applies to the table owner too, so even the
    // owner session needs the GUC that withOrg() sets.
    await db.query(`SELECT set_config('app.current_org', $1, false)`, [ORG]);

    await db.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$1,now(),now())`,
      [ORG]
    );
    for (const t of [TRIP, OTHER_TRIP]) {
      await db.query(
        `INSERT INTO "Trip" ("id","orgId","tripNumber","status","updatedAt")
         VALUES ($1,$2,$3,'Planning',now())`,
        [t, ORG, t]
      );
    }
    await db.query(
      `INSERT INTO "Order" ("id","orgId","customerName","origin","destination","updatedAt")
       VALUES ($1,$2,'Cust','A','B',now())`,
      [ORDER, ORG]
    );
    for (const l of [LOAD, OTHER_LOAD]) {
      await db.query(
        `INSERT INTO "Load" ("id","orgId","origin","destination","customerName","updatedAt")
         VALUES ($1,$2,'A','B','Cust',now())`,
        [l, ORG]
      );
    }
    await db.query(
      `INSERT INTO "Vehicle" ("id","orgId","orderId","position","source","updatedAt")
       VALUES ($1,$2,$3,1,'manual',now())`,
      [VEHICLE, ORG, ORDER]
    );
    await db.query(
      `INSERT INTO "TripLoad" ("id","orgId","tripId","loadId","addedByUserId")
       VALUES ($1,$2,$3,$4,'test_user')`,
      [TRIP_LOAD, ORG, TRIP, LOAD]
    );
    for (let n = 1; n <= 6; n++) {
      await db.query(
        `INSERT INTO "TripStop" ("id","orgId","tripId","sequence","name","updatedAt")
         VALUES ($1,$2,$3,$4,$5,now())`,
        [stopId(n), ORG, TRIP, n, `Stop ${n}`]
      );
    }
    // A stop belonging to a DIFFERENT trip in the SAME org — the cross-trip probe.
    await db.query(
      `INSERT INTO "TripStop" ("id","orgId","tripId","sequence","name","updatedAt")
       VALUES ($1,$2,$3,1,'Other trip stop',now())`,
      [`${RUN}_stop_other`, ORG, OTHER_TRIP]
    );
  });

  afterAll(async () => {
    if (!db) return;
    // Organization cascades to every trip table, so one delete cleans up.
    await db.query(`DELETE FROM "Organization" WHERE "id" = $1`, [ORG]).catch(() => {});
    await db.end();
  });

  it("1. REFUSES the naive shift — this is the bug the two-phase rule exists for", async () => {
    await resetStops();
    await db.query("BEGIN");
    let code: string | undefined;
    try {
      await db.query(
        `UPDATE "TripStop" SET "sequence" = "sequence" + 1
         WHERE "orgId" = $1 AND "tripId" = $2 AND "sequence" >= 2`,
        [ORG, TRIP]
      );
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    await db.query("ROLLBACK");

    // If this ever stops throwing, the unique was dropped or made DEFERRABLE —
    // either way the reorder contract changed and the writer must be revisited.
    expect(code).toBe(UNIQUE_VIOLATION);
  });

  it("2. two-phase park-then-write REVERSES all six stops in one transaction", async () => {
    await resetStops();
    expect(await orderedStopIds()).toEqual([1, 2, 3, 4, 5, 6].map(stopId));

    const reversed = [6, 5, 4, 3, 2, 1].map(stopId);
    await db.query("BEGIN");
    // Phase 1: park every stop on the trip above the target range. The park
    // offset is exactly why TripStop_sequence_check has NO upper bound.
    await db.query(
      `UPDATE "TripStop" SET "sequence" = "sequence" + 1000000 WHERE "orgId" = $1 AND "tripId" = $2`,
      [ORG, TRIP]
    );
    // Phase 2: write the final dense 1..N.
    for (const [i, id] of reversed.entries()) {
      await db.query(`UPDATE "TripStop" SET "sequence" = $1 WHERE "orgId" = $2 AND "id" = $3`, [
        i + 1,
        ORG,
        id,
      ]);
    }
    await db.query("COMMIT");

    expect(await orderedStopIds()).toEqual(reversed);
  });

  it("2b. two-phase handles a single-element move (drag stop 5 to the front)", async () => {
    await resetStops();
    const moved = [5, 1, 2, 3, 4, 6].map(stopId);
    await db.query("BEGIN");
    await db.query(
      `UPDATE "TripStop" SET "sequence" = "sequence" + 1000000 WHERE "orgId" = $1 AND "tripId" = $2`,
      [ORG, TRIP]
    );
    for (const [i, id] of moved.entries()) {
      await db.query(`UPDATE "TripStop" SET "sequence" = $1 WHERE "orgId" = $2 AND "id" = $3`, [
        i + 1,
        ORG,
        id,
      ]);
    }
    await db.query("COMMIT");
    expect(await orderedStopIds()).toEqual(moved);
  });

  it("3. a movement CANNOT borrow a stop from another trip (3-column stop FK)", async () => {
    let code: string | undefined;
    try {
      await db.query(
        `INSERT INTO "VehicleMovement"
           ("id","orgId","tripId","tripLoadId","loadId","vehicleId","pickupStopId","deliveryStopId","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
        [
          `${RUN}_vm_crosstrip`,
          ORG,
          TRIP,
          TRIP_LOAD,
          LOAD,
          VEHICLE,
          `${RUN}_stop_other`, // belongs to OTHER_TRIP
          stopId(2),
        ]
      );
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    // With a single-column pickupStopId FK this insert SUCCEEDS and silently
    // corrupts the capacity timeline and the AllDelivered derivation.
    expect(code).toBe(FK_VIOLATION);
  });

  it("4. a movement's loadId CANNOT disagree with its membership (3-column tripLoad FK)", async () => {
    let code: string | undefined;
    try {
      await db.query(
        `INSERT INTO "VehicleMovement"
           ("id","orgId","tripId","tripLoadId","loadId","vehicleId","pickupStopId","deliveryStopId","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
        [
          `${RUN}_vm_badload`,
          ORG,
          TRIP,
          TRIP_LOAD, // membership points at LOAD
          OTHER_LOAD, // but the movement claims OTHER_LOAD
          VEHICLE,
          stopId(1),
          stopId(2),
        ]
      );
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    expect(code).toBe(FK_VIOLATION);
  });

  it("5. pickup and delivery must be different stops", async () => {
    let code: string | undefined;
    try {
      await db.query(
        `INSERT INTO "VehicleMovement"
           ("id","orgId","tripId","tripLoadId","loadId","vehicleId","pickupStopId","deliveryStopId","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7,now())`,
        [`${RUN}_vm_samestop`, ORG, TRIP, TRIP_LOAD, LOAD, VEHICLE, stopId(1)]
      );
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    // A zero-length leg is a run the mileage engine happily prices at 0.
    expect(code).toBe(CHECK_VIOLATION);
  });

  it("6. C-1: one ACTIVE membership per load, but a soft-removed one does not burn the key", async () => {
    // A second ACTIVE membership for the same load is refused...
    let dupCode: string | undefined;
    try {
      await db.query(
        `INSERT INTO "TripLoad" ("id","orgId","tripId","loadId","addedByUserId")
         VALUES ($1,$2,$3,$4,'test_user')`,
        [`${RUN}_tl_dup`, ORG, OTHER_TRIP, LOAD]
      );
    } catch (e) {
      dupCode = (e as { code?: string }).code;
    }
    expect(dupCode).toBe(UNIQUE_VIOLATION);

    // ...but after a soft removal the same load is re-addable to another trip,
    // and the removal evidence survives. A full @@unique would have forced an
    // upsert here that destroyed removedAt / removedByUserId / removalReason.
    await db.query(
      `UPDATE "TripLoad" SET "removedAt" = now(), "removedByUserId" = 'test_user',
                             "removalReason" = 'reassigned'
       WHERE "orgId" = $1 AND "id" = $2`,
      [ORG, TRIP_LOAD]
    );
    await db.query(
      `INSERT INTO "TripLoad" ("id","orgId","tripId","loadId","addedByUserId")
       VALUES ($1,$2,$3,$4,'test_user')`,
      [`${RUN}_tl_readd`, ORG, OTHER_TRIP, LOAD]
    );

    const { rows } = await db.query<{ id: string; removalReason: string | null }>(
      `SELECT "id", "removalReason" FROM "TripLoad" WHERE "orgId" = $1 AND "loadId" = $2 ORDER BY "id"`,
      [ORG, LOAD]
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === TRIP_LOAD)?.removalReason).toBe("reassigned");

    // Restore for any later test: the re-add now owns the active slot.
    await db.query(`DELETE FROM "TripLoad" WHERE "orgId" = $1 AND "id" = $2`, [
      ORG,
      `${RUN}_tl_readd`,
    ]);
    await db.query(
      `UPDATE "TripLoad" SET "removedAt" = NULL, "removedByUserId" = NULL, "removalReason" = NULL
       WHERE "orgId" = $1 AND "id" = $2`,
      [ORG, TRIP_LOAD]
    );
  });

  it("7. a removal must record WHO alongside WHEN", async () => {
    let code: string | undefined;
    try {
      await db.query(`UPDATE "TripLoad" SET "removedAt" = now() WHERE "orgId" = $1 AND "id" = $2`, [
        ORG,
        TRIP_LOAD,
      ]);
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    expect(code).toBe(CHECK_VIOLATION);
  });

  it("8. a Cancelled trip must carry cancelledAt", async () => {
    let code: string | undefined;
    try {
      await db.query(`UPDATE "Trip" SET "status" = 'Cancelled' WHERE "orgId" = $1 AND "id" = $2`, [
        ORG,
        OTHER_TRIP,
      ]);
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    expect(code).toBe(CHECK_VIOLATION);
  });
});
