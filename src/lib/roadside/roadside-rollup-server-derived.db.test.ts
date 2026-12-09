import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  VALID_VIOLATION, countRows, ctx, vctx, inspectionRow, jsonRequest, seedDriver, seedOrg, teardownOrg,
} from "../../../tests/helpers/roadside-db";

/**
 * THE headline (C-2, ARCH-SPEC-tree2 §8.1): outOfService/totalFineCents are
 * SERVER-DERIVED. Through the REAL routes (auth mocked; withOrg, prisma,
 * write.ts real): a body typing the rollup is a 400 with NOTHING written,
 * the rollup follows the violation rows on every add/edit/remove, and the
 * MIXED body { city, totalFineCents } (refute F2 — the C-31 silent-drop
 * route zod v4's default strip would take) is a 400 with city unchanged.
 *
 * Falsified by (a) removing `.strict()` from roadsideInspectionUpdateSchema
 * → case (vii) 200 with city written → red (case (iii) alone stays green
 * under strip: {} → "Nothing to update"); (b) deleting the `data: rollup`
 * update in recomputeRollup → (ii) red.
 */
const URL = process.env.DATABASE_URL;
const RUN = `rsd-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const session = { orgId: ORG_ID, role: "admin", email: "admin@example.com", userId: `user-${RUN}` };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { POST as postInspection } from "@/app/api/safety/roadside/route";
import { PATCH as patchInspection } from "@/app/api/safety/roadside/[id]/route";
import { POST as postViolation } from "@/app/api/safety/roadside/[id]/violations/route";
import { DELETE as deleteViolation, PATCH as patchViolation } from "@/app/api/safety/roadside/[id]/violations/[violationId]/route";

const header = { reportNumber: `TX-${RUN}`, inspectionDate: "2026-08-30", level: 1, driverId: DRIVER_ID, city: "Lubbock" };

describe.skipIf(!URL)("roadside rollup is server-derived (C-2, §8.1)", () => {
  let pool: pg.Pool;
  let inspectionId = "";
  let firstViolationId = "";
  let secondViolationId = "";

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG_ID, `RSD ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER_ID, `Driver ${RUN}`);
  });
  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await pool.end();
  });

  it("(i) POST create carrying outOfService/totalFineCents is a 400 and NOTHING is written", async () => {
    const res = await postInspection(jsonRequest("/api/safety/roadside", "POST", { ...header, outOfService: false, totalFineCents: 0 }));
    expect(res.status).toBe(400);
    expect(await countRows(pool, "RoadsideInspection", ORG_ID)).toBe(0);
  });

  it("(ii) a clean create starts at false/0; an OOS $500 violation flips the row to true/50000", async () => {
    const created = await postInspection(jsonRequest("/api/safety/roadside", "POST", header));
    expect(created.status).toBe(201);
    inspectionId = (await created.json()).inspection.id;
    expect(await inspectionRow(pool, inspectionId)).toMatchObject({ outOfService: false, totalFineCents: 0 });

    const res = await postViolation(jsonRequest(`/api/safety/roadside/${inspectionId}/violations`, "POST", VALID_VIOLATION), ctx(inspectionId));
    expect(res.status).toBe(201);
    const body = await res.json();
    firstViolationId = body.violation.id;
    expect(body.inspection).toMatchObject({ outOfService: true, totalFineCents: 50000 });
    expect(await inspectionRow(pool, inspectionId)).toMatchObject({ outOfService: true, totalFineCents: 50000 });
  });

  it("(iii) PATCH [id] { outOfService:false, totalFineCents:0 } is a 400 and the row still reads true/50000", async () => {
    const res = await patchInspection(jsonRequest(`/api/safety/roadside/${inspectionId}`, "PATCH", { outOfService: false, totalFineCents: 0 }), ctx(inspectionId));
    expect(res.status).toBe(400);
    expect(await inspectionRow(pool, inspectionId)).toMatchObject({ outOfService: true, totalFineCents: 50000 });
  });

  it("(iv) a second, non-OOS $12.50 violation → true/51250 (integer addition)", async () => {
    const res = await postViolation(
      jsonRequest(`/api/safety/roadside/${inspectionId}/violations`, "POST", { ...VALID_VIOLATION, outOfService: false, fineCents: 1250, unitType: "Driver", section: "395.8(a)" }),
      ctx(inspectionId)
    );
    expect(res.status).toBe(201);
    secondViolationId = (await res.json()).violation.id;
    expect(await inspectionRow(pool, inspectionId)).toMatchObject({ outOfService: true, totalFineCents: 51250 });
  });

  it("(v) editing the OOS violation to non-OOS / $0 → false/1250", async () => {
    const res = await patchViolation(
      jsonRequest(`/api/safety/roadside/${inspectionId}/violations/${firstViolationId}`, "PATCH", { outOfService: false, fineCents: 0 }),
      vctx(inspectionId, firstViolationId)
    );
    expect(res.status).toBe(200);
    expect(await inspectionRow(pool, inspectionId)).toMatchObject({ outOfService: false, totalFineCents: 1250 });
  });

  it("(vi) removing the second violation → false/0", async () => {
    const res = await deleteViolation(jsonRequest(`/api/safety/roadside/${inspectionId}/violations/${secondViolationId}`, "DELETE"), vctx(inspectionId, secondViolationId));
    expect(res.status).toBe(200);
    expect((await res.json()).inspection).toMatchObject({ outOfService: false, totalFineCents: 0 });
    expect(await inspectionRow(pool, inspectionId)).toMatchObject({ outOfService: false, totalFineCents: 0 });
    expect(await countRows(pool, "RoadsideViolation", ORG_ID)).toBe(1);
  });

  it("(vii) the MIXED body { city, totalFineCents } is a 400 — city unchanged AND rollup unchanged (F2 / C-31)", async () => {
    const before = await inspectionRow(pool, inspectionId);
    const res = await patchInspection(jsonRequest(`/api/safety/roadside/${inspectionId}`, "PATCH", { city: "Amarillo", totalFineCents: 0 }), ctx(inspectionId));
    expect(res.status).toBe(400);
    const after = await inspectionRow(pool, inspectionId);
    expect(after).toMatchObject({ city: "Lubbock", outOfService: before!.outOfService, totalFineCents: before!.totalFineCents });
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });
});
