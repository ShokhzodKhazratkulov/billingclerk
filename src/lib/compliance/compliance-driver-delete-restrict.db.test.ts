import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * C-28, F-1 (§12.1 — "the single most important falsification in the tree").
 * A driver with a live compliance file must NOT be deletable: the DQ file is
 * RETENTION, not profile data (DriverDocument's Cascade shape, which this
 * spine deliberately does not copy — the client stopped selecting that table
 * in release 1, PR #435; it was dropped in release 2, migration 20260829160000).
 * Through the REAL DELETE handler of
 * /api/drivers/route.ts, with only auth mocked.
 *
 * The mechanism is not invented here: isFkViolation
 * (src/lib/prisma-errors.ts:53-57) already matches both Prisma P2003 and the
 * raw SQLSTATE 23503 "violates RESTRICT setting of foreign key constraint"
 * shape observed live on Neon, and the DELETE handler's existing catch
 * already routes it to 409.
 */
const URL = process.env.DATABASE_URL;
const RUN = `cddr-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;

const session = {
  orgId: ORG_ID,
  role: "admin",
  email: "admin@example.com",
  userId: `user-${RUN}`,
};
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { DELETE } from "@/app/api/drivers/route";

function deleteRequest(id: string) {
  return new NextRequest(`http://local/api/drivers?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

describe.skipIf(!URL)("driver delete is RESTRICTed by a live compliance file (F-1, C-28)", () => {
  let pool: pg.Pool;
  let docId: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `CDDR ${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`,
      [DRIVER_ID, ORG_ID, `Driver ${RUN}`]
    );
    docId = `doc-${RUN}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Document','CDL',now())`,
      [docId, ORG_ID, DRIVER_ID]
    );
    await pool.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,'Document', now() + interval '1 year')`,
      [`v-${RUN}`, ORG_ID, docId]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("returns 409 (never 500, never a silent 200) and the driver + doc BOTH still exist afterward", async () => {
    const res = await DELETE(deleteRequest(DRIVER_ID));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/set them Inactive instead/i);
    // C4/L1-F3: the refusal must name the ACTUAL blocker — this driver has no
    // load/settlement history, only a live compliance file, so a message that
    // only mentioned "load or settlement" would be a false statement.
    expect(body.error).toMatch(/compliance-document/i);

    const driverRow = await pool.query(`SELECT id FROM "Driver" WHERE id = $1`, [DRIVER_ID]);
    expect(driverRow.rowCount).toBe(1);
    const docRow = await pool.query(`SELECT id FROM "ComplianceDoc" WHERE id = $1`, [docId]);
    expect(docRow.rowCount).toBe(1);
  });
});
