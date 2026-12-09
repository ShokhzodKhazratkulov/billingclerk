import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { randomUUID } from "node:crypto";
import { deleteLoadsWithP6Mirrors } from "../../../tests/helpers/p6-cleanup";
import {
  VALID_VIOLATION, countRows, ctx, vctx, inspectionRow, jsonRequest,
  seedDriver, seedInspection, seedOrg, seedTrailer, seedTrip, seedTruck, seedViolation, teardownOrg,
} from "../../../tests/helpers/roadside-db";

/**
 * C-6 (ARCH-SPEC-tree2 §8.3) through the REAL routes. Org B's session:
 * (1) naming A's driver/co-driver/truck/trailer/trip/load on a create →
 * 404 <x>-not-found, nothing written — "row-scope ≠ pointer-scope": the
 * composite FK is checked against (B, A's-id) and would ALSO refuse, but the
 * resolver is what makes it a 404 with nothing attempted and the only
 * control for a BYPASSRLS writer (§12.2); (2) every [id] route with A's
 * inspection id → 404, A untouched; (3) A's violation id under B's own
 * inspection → 404; (4) a client-supplied reportFileKey → 400 (strict);
 * (5) a pointer hand-set OUTSIDE A's namespace → 404 + captureError on
 * download; (6) the positive control: A reads A → 200.
 *
 * Falsified by deleting the driverId branch of resolveSubjects → case (1)
 * driver answers 409 subject-gone (23503 through isFkViolation) instead of
 * 404 → red (refute F7).
 */
const URL = process.env.DATABASE_URL;
const RUN = `rco-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_A = `orgA-${RUN}`;
const ORG_B = `orgB-${RUN}`;
const A = { driver: `drvA-${RUN}`, driver2: `drvA2-${RUN}`, truck: `trkA-${RUN}`, trailer: `trlA-${RUN}`, trip: `tripA-${RUN}`, inspection: `inspA-${RUN}`, violation: `vA-${RUN}` };
const B = { driver: `drvB-${RUN}`, inspection: `inspB-${RUN}` };

const { sessionRef, captureError } = vi.hoisted(() => ({
  sessionRef: { current: { orgId: "", role: "admin", email: "a@example.com", userId: "u1" } },
  captureError: vi.fn(),
}));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => sessionRef.current) }));
vi.mock("@/lib/observe", () => ({ captureError }));

import { POST as postInspection } from "@/app/api/safety/roadside/route";
import { GET as getInspection, PATCH as patchInspection } from "@/app/api/safety/roadside/[id]/route";
import { POST as postViolation } from "@/app/api/safety/roadside/[id]/violations/route";
import { DELETE as deleteViolation, PATCH as patchViolation } from "@/app/api/safety/roadside/[id]/violations/[violationId]/route";
import { POST as postCertify } from "@/app/api/safety/roadside/[id]/certify/route";
import { POST as postStatus } from "@/app/api/safety/roadside/[id]/status/route";
import { GET as getReport } from "@/app/api/safety/roadside/[id]/report/route";

const asOrg = (orgId: string) => { sessionRef.current = { orgId, role: "admin", email: `${orgId}@example.com`, userId: `u-${orgId}` }; };

describe.skipIf(!URL)("roadside cross-tenant isolation (C-6, §8.3)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  let loadA = "";

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await seedOrg(pool, ORG_A, `RCO A ${RUN}`);
    await seedOrg(pool, ORG_B, `RCO B ${RUN}`);
    await seedDriver(pool, ORG_A, A.driver, "Driver A");
    await seedDriver(pool, ORG_A, A.driver2, "Driver A2");
    await seedTruck(pool, ORG_A, A.truck, `unitA-${RUN}`);
    await seedTrailer(pool, ORG_A, A.trailer, `trA-${RUN}`);
    await seedTrip(pool, ORG_A, A.trip, `T-${RUN}`);
    // A Load via Prisma (owner client, RLS bypassed) — the P6 mirror triggers
    // fire on insert; cleanup goes through deleteLoadsWithP6Mirrors.
    const load = await prisma.load.create({ data: { orgId: ORG_A, customerName: "Acme", origin: "Dallas, TX", destination: "Austin, TX" } });
    loadA = load.id;
    await seedInspection(pool, { id: A.inspection, orgId: ORG_A, reportNumber: `RA-${RUN}`, driverId: A.driver });
    await seedViolation(pool, { id: A.violation, orgId: ORG_A, inspectionId: A.inspection, fineCents: 50000, outOfService: true });
    await seedDriver(pool, ORG_B, B.driver, "Driver B");
    await seedInspection(pool, { id: B.inspection, orgId: ORG_B, reportNumber: `RB-${RUN}`, driverId: B.driver });
  });
  afterAll(async () => {
    await prisma.$transaction((tx) => deleteLoadsWithP6Mirrors(tx, ORG_A, [loadA]));
    await teardownOrg(pool, ORG_B);
    await teardownOrg(pool, ORG_A);
    await prisma.$disconnect();
    await pool.end();
  });
  beforeEach(() => captureError.mockClear());

  // <= 40 chars (RoadsideInspection_text_check mirrors ROADSIDE_TEXT_LIMITS).
  const header = () => ({ reportNumber: `RBX-${randomUUID().slice(0, 12)}`, inspectionDate: "2026-08-30", level: 1, driverId: B.driver });

  it.each([
    ["driverId", () => ({ ...header(), driverId: A.driver }), "driver-not-found"],
    ["coDriverId", () => ({ ...header(), coDriverId: A.driver2 }), "co-driver-not-found"],
    ["truckId", () => ({ ...header(), truckId: A.truck }), "truck-not-found"],
    ["trailerId", () => ({ ...header(), trailerId: A.trailer }), "trailer-not-found"],
    ["tripId", () => ({ ...header(), tripId: A.trip }), "trip-not-found"],
    ["loadId", () => ({ ...header(), loadId: loadA }), "load-not-found"],
  ])("(1) B naming A's %s on a create → 404 %s, nothing written in B", async (_field, body, code) => {
    asOrg(ORG_B);
    const before = await countRows(pool, "RoadsideInspection", ORG_B);
    const res = await postInspection(jsonRequest("/api/safety/roadside", "POST", body()));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe(code);
    expect(await countRows(pool, "RoadsideInspection", ORG_B)).toBe(before);
  });

  it("(2a) GET / PATCH header / PATCH archive with A's inspection id, as B → 404; A's row untouched (updatedAt, city)", async () => {
    asOrg(ORG_B);
    const before = await inspectionRow(pool, A.inspection);
    const id = A.inspection;
    expect((await getInspection(jsonRequest(`/api/safety/roadside/${id}`, "GET"), ctx(id))).status).toBe(404);
    expect((await patchInspection(jsonRequest(`/api/safety/roadside/${id}`, "PATCH", { city: "Reno" }), ctx(id))).status).toBe(404);
    expect((await patchInspection(jsonRequest(`/api/safety/roadside/${id}`, "PATCH", { archived: true }), ctx(id))).status).toBe(404);
    const after = await inspectionRow(pool, A.inspection);
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
    expect(after!.city).toBeNull();
    expect(after!.archivedAt).toBeNull();
  });

  it("(2b) violations POST / certify / status / report GET with A's inspection id, as B → 404; A's status and violation count untouched", async () => {
    asOrg(ORG_B);
    const id = A.inspection;
    expect((await postViolation(jsonRequest(`/api/safety/roadside/${id}/violations`, "POST", VALID_VIOLATION), ctx(id))).status).toBe(404);
    expect((await postCertify(jsonRequest(`/api/safety/roadside/${id}/certify`, "POST", {}), ctx(id))).status).toBe(404);
    expect((await postStatus(jsonRequest(`/api/safety/roadside/${id}/status`, "POST", { action: "close" }), ctx(id))).status).toBe(404);
    expect((await getReport(jsonRequest(`/api/safety/roadside/${id}/report`, "GET"), ctx(id))).status).toBe(404);
    expect((await inspectionRow(pool, A.inspection))!.status).toBe("Open");
    expect(await countRows(pool, "RoadsideViolation", ORG_A)).toBe(1);
  });

  it("(3) A's violation id under B's OWN inspection → 404 on PATCH and DELETE; A's violation untouched", async () => {
    asOrg(ORG_B);
    expect((await patchViolation(jsonRequest(`/api/safety/roadside/${B.inspection}/violations/${A.violation}`, "PATCH", { fineCents: 0 }), vctx(B.inspection, A.violation))).status).toBe(404);
    expect((await deleteViolation(jsonRequest(`/api/safety/roadside/${B.inspection}/violations/${A.violation}`, "DELETE"), vctx(B.inspection, A.violation))).status).toBe(404);
    const v = await pool.query<{ fineCents: number }>(`SELECT "fineCents" FROM "RoadsideViolation" WHERE id = $1`, [A.violation]);
    expect(v.rowCount).toBe(1);
    expect(v.rows[0].fineCents).toBe(50000);
  });

  it("(4) a client-supplied reportFileKey on PATCH is a 400 — the pointer never reaches the row (strict)", async () => {
    asOrg(ORG_B);
    const res = await patchInspection(
      jsonRequest(`/api/safety/roadside/${B.inspection}`, "PATCH", { reportFileKey: `documents/roadside-reports/${ORG_A}/x.pdf` }),
      ctx(B.inspection)
    );
    expect(res.status).toBe(400);
    expect((await inspectionRow(pool, B.inspection))!.reportFileKey).toBeNull();
  });

  it("(5) A's reportFileKey hand-set under B's namespace → GET report as A is 404 + captureError once (defense in depth)", async () => {
    await pool.query(`UPDATE "RoadsideInspection" SET "reportFileKey" = $2 WHERE id = $1`, [A.inspection, `documents/roadside-reports/${ORG_B}/private.pdf`]);
    asOrg(ORG_A);
    const res = await getReport(jsonRequest(`/api/safety/roadside/${A.inspection}/report`, "GET"), ctx(A.inspection));
    expect(res.status).toBe(404);
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ scope: "api.safety.roadside.report.namespace" }));
    await pool.query(`UPDATE "RoadsideInspection" SET "reportFileKey" = NULL WHERE id = $1`, [A.inspection]);
  });

  it("(6) positive control: A's own session reads A's inspection → 200 with its violation — the 404s above are tenancy, not a broken id", async () => {
    asOrg(ORG_A);
    const res = await getInspection(jsonRequest(`/api/safety/roadside/${A.inspection}`, "GET"), ctx(A.inspection));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.inspection.id).toBe(A.inspection);
    expect(body.violations).toHaveLength(1);
  });
});
