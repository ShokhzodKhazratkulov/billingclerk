import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  seedInspection,
  seedOrg,
  teardownOrg,
} from "../../tests/helpers/roadside-db";

const { deleteDocument } = vi.hoisted(() => ({
  deleteDocument: vi.fn(async () => undefined),
}));

vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return { ...actual, deleteDocument };
});
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { withOrg } from "@/lib/with-org";
import {
  createStorageCleanupIntentInTx,
  reconcileStorageWriteIntents,
} from "./storage-write-intent";

const URL = process.env.DATABASE_URL;
const RUN = `swi-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const FIRST_ID = `insp-a-${RUN}`;
const SECOND_ID = `insp-b-${RUN}`;
const OLD_KEY =
  `documents/roadside-reports/${ORG_ID}/2026/08/shared.pdf`;
const NEW_KEY =
  `documents/roadside-reports/${ORG_ID}/2026/08/replacement.pdf`;

/**
 * A reportFileKey is intentionally not UNIQUE. This real-PostgreSQL
 * regression proves replacement cleanup treats every same-org pointer as an
 * authoritative receipt: replacing inspection A must not delete the object
 * while inspection B still names it.
 */
describe.skipIf(!URL)("roadside replacement cleanup shared-pointer safety", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 2 });
    await seedOrg(pool, ORG_ID, `Storage intent ${RUN}`);
    // Level 5 is the only driverless inspection level.
    await seedInspection(pool, {
      id: FIRST_ID,
      orgId: ORG_ID,
      reportNumber: `A-${RUN}`,
      level: 5,
    });
    await seedInspection(pool, {
      id: SECOND_ID,
      orgId: ORG_ID,
      reportNumber: `B-${RUN}`,
      level: 5,
    });
    await pool.query(
      `UPDATE "RoadsideInspection"
       SET "reportFileKey" = $1, "reportFilename" = 'shared.pdf'
       WHERE "orgId" = $2`,
      [OLD_KEY, ORG_ID]
    );
  });

  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await pool.end();
  });

  it("keeps the shared object while a sibling inspection still receipts it", async () => {
    await withOrg(ORG_ID, async (tx) => {
      await tx.$executeRaw`
        UPDATE "RoadsideInspection"
        SET "reportFileKey" = ${NEW_KEY}, "reportFilename" = 'replacement.pdf'
        WHERE "orgId" = ${ORG_ID} AND "id" = ${FIRST_ID}
      `;
      await createStorageCleanupIntentInTx(tx, {
        orgId: ORG_ID,
        key: OLD_KEY,
        surface: "roadside-report",
      });
    });
    await pool.query(
      `UPDATE "AgentCursor"
       SET "updatedAt" = $1
       WHERE "orgId" = $2`,
      [new Date("2026-08-29T00:00:00.000Z"), ORG_ID]
    );

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: new Date("2026-08-30T00:00:00.000Z"),
    });

    expect(result).toEqual({
      scanned: 1,
      cleaned: 0,
      receipted: 1,
      failed: 0,
      deadlineReached: false,
    });
    expect(deleteDocument).not.toHaveBeenCalled();
    const rows = await pool.query<{ id: string; reportFileKey: string | null }>(
      `SELECT "id", "reportFileKey"
       FROM "RoadsideInspection"
       WHERE "orgId" = $1
       ORDER BY "id"`,
      [ORG_ID]
    );
    expect(new Map(rows.rows.map((row) => [row.id, row.reportFileKey]))).toEqual(
      new Map([
        [FIRST_ID, NEW_KEY],
        [SECOND_ID, OLD_KEY],
      ])
    );
    const cursors = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM "AgentCursor"
       WHERE "orgId" = $1`,
      [ORG_ID]
    );
    expect(cursors.rows[0].count).toBe(0);
  });
});
