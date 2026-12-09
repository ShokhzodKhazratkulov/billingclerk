import { describe, expect, it } from "vitest";
import pg from "pg";

const databaseUrl =
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.LIVE_DATABASE_URL : undefined;

/**
 * Opt-in real-PostgreSQL proof for the Driver → Settlement lock order used by
 * PATCH /api/settlements. It is read-only: transactions acquire row locks and
 * roll forward without changing either row. The route-level test separately
 * pins the SQL order; this catches the database schedule that a mock cannot.
 */
describe.skipIf(!databaseUrl)("settlement finalize/void lock order", () => {
  it("serializes two same-driver lifecycles without a lock cycle", async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      const candidate = await first.query<{
        orgId: string;
        driverId: string;
        settlementIds: string[];
      }>(`
        SELECT s."orgId", s."driverId",
               (array_agg(s.id ORDER BY s."periodEnd", s.id))[1:2] AS "settlementIds"
        FROM "Settlement" s
        GROUP BY s."orgId", s."driverId"
        HAVING count(*) >= 2
        LIMIT 1
      `);
      const row = candidate.rows[0];
      if (!row || row.settlementIds.length < 2) return;

      await first.query("BEGIN");
      await second.query("BEGIN");
      await first.query("SET LOCAL lock_timeout = '3s'");
      await second.query("SET LOCAL lock_timeout = '3s'");

      await first.query(
        `SELECT id FROM "Driver" WHERE id = $1 AND "orgId" = $2 FOR UPDATE`,
        [row.driverId, row.orgId]
      );

      // The competing lifecycle stops at Driver; it cannot hold its current
      // Settlement while waiting and therefore cannot form the old cycle.
      let secondAcquiredDriver = false;
      const secondDriverLock = second
        .query(
          `SELECT id FROM "Driver" WHERE id = $1 AND "orgId" = $2 FOR UPDATE`,
          [row.driverId, row.orgId]
        )
        .then(() => {
          secondAcquiredDriver = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(secondAcquiredDriver).toBe(false);

      await first.query(
        `SELECT id FROM "Settlement" WHERE id = $1 AND "orgId" = $2 FOR UPDATE`,
        [row.settlementIds[1], row.orgId]
      );
      await first.query(
        `SELECT id FROM "Settlement"
         WHERE "orgId" = $1 AND "driverId" = $2
           AND status IN ('Finalized', 'Paid')
         ORDER BY "periodEnd", "createdAt", id
         FOR UPDATE`,
        [row.orgId, row.driverId]
      );
      await first.query("COMMIT");

      await secondDriverLock;
      await second.query(
        `SELECT id FROM "Settlement" WHERE id = $1 AND "orgId" = $2 FOR UPDATE`,
        [row.settlementIds[0], row.orgId]
      );
      await second.query("COMMIT");
      expect(secondAcquiredDriver).toBe(true);
    } finally {
      await first.query("ROLLBACK").catch(() => undefined);
      await second.query("ROLLBACK").catch(() => undefined);
      first.release();
      second.release();
      await pool.end();
    }
  });
});
