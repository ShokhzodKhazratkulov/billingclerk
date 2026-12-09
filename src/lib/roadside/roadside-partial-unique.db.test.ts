import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { ctx, inspectionRow, jsonRequest, seedDriver, seedOrg, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * C-1 (ARCH-SPEC-tree2 §2, §9.3): RoadsideInspection_orgId_reportNumber_
 * active_key is PARTIAL (WHERE "archivedAt" IS NULL). A full unique would let
 * an archived, mis-entered report burn its number forever. Through the real
 * routes: (i) archive → re-create the same reportNumber SUCCEEDS; (ii) a
 * second ACTIVE row with the number → 409 report-number-active (the
 * writer's SAVEPOINT-classified 23505, C-7); (iii) the static half parses
 * the migration for the predicate.
 */
const URL = process.env.DATABASE_URL;
const RUN = `rpu-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const session = { orgId: ORG_ID, role: "admin", email: "admin@example.com", userId: `user-${RUN}` };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { POST as postInspection } from "@/app/api/safety/roadside/route";
import { PATCH as patchInspection } from "@/app/api/safety/roadside/[id]/route";

const REPORT = `TX-${RUN}`;
const header = { reportNumber: REPORT, inspectionDate: "2026-08-30", level: 1, driverId: DRIVER_ID };

describe("roadside partial unique — STATIC (migration SQL)", () => {
  it("RoadsideInspection_orgId_reportNumber_active_key is declared WHERE \"archivedAt\" IS NULL", () => {
    const sql = stripSqlComments(readFileSync(join(process.cwd(), "prisma/migrations/20260830110000_roadside_register/migration.sql"), "utf8"));
    const marker = `CREATE UNIQUE INDEX "RoadsideInspection_orgId_reportNumber_active_key"`;
    const start = sql.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    expect(sql.slice(start, sql.indexOf(";", start)).replace(/\s+/g, " ")).toContain(`WHERE "archivedAt" IS NULL`);
  });
});

describe.skipIf(!URL)("roadside partial unique — EXECUTED through the routes (C-1)", () => {
  let pool: pg.Pool;
  let firstId = "";
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG_ID, `RPU ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER_ID, `Driver ${RUN}`);
  });
  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await pool.end();
  });

  it("(ii) a second ACTIVE inspection with the same report number → 409 report-number-active, nothing written", async () => {
    const first = await postInspection(jsonRequest("/api/safety/roadside", "POST", header));
    expect(first.status).toBe(201);
    firstId = (await first.json()).inspection.id;
    const dup = await postInspection(jsonRequest("/api/safety/roadside", "POST", header));
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: "report-number-active", reportNumber: REPORT });
    const n = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "RoadsideInspection" WHERE "orgId" = $1`, [ORG_ID]);
    expect(n.rows[0].n).toBe(1);
  });

  it("(i) archive the first, then re-create the SAME report number → 201 (the C-1 assertion); restoring the archived one → 409", async () => {
    const archived = await patchInspection(jsonRequest(`/api/safety/roadside/${firstId}`, "PATCH", { archived: true }), ctx(firstId));
    expect(archived.status).toBe(200);
    expect((await inspectionRow(pool, firstId))!.archivedAt).not.toBeNull();
    const recreated = await postInspection(jsonRequest("/api/safety/roadside", "POST", header));
    expect(recreated.status).toBe(201);
    expect((await recreated.json()).inspection.id).not.toBe(firstId);
    const restore = await patchInspection(jsonRequest(`/api/safety/roadside/${firstId}`, "PATCH", { archived: false }), ctx(firstId));
    expect(restore.status).toBe(409);
    expect((await restore.json()).error).toBe("report-number-active");
  });
});
