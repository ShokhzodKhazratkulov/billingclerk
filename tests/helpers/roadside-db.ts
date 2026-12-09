/**
 * Raw-SQL fixtures for the roadside *.db.test.ts suites (ARCH-SPEC-tree2
 * §9.2). Lives under tests/helpers (beside p6-cleanup.ts), OUTSIDE src/, so
 * the single-writer scan never mistakes a fixture INSERT for a product
 * writer. Every id is RUN-scoped; teardown deletes in FK order scoped by the
 * run's org only — never a broad DELETE (the §0.8 Wave A leak).
 */
import type pg from "pg";
import { NextRequest } from "next/server";

export async function seedOrg(pool: pg.Pool, orgId: string, name: string): Promise<void> {
  await pool.query(`INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`, [orgId, name]);
}

export async function seedDriver(pool: pg.Pool, orgId: string, id: string, name: string): Promise<void> {
  await pool.query(`INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`, [id, orgId, name]);
}

export async function seedTruck(pool: pg.Pool, orgId: string, id: string, unitNumber: string): Promise<void> {
  await pool.query(`INSERT INTO "Truck" ("id","orgId","unitNumber","updatedAt") VALUES ($1,$2,$3,now())`, [id, orgId, unitNumber]);
}

export async function seedTrailer(pool: pg.Pool, orgId: string, id: string, unitNumber: string): Promise<void> {
  await pool.query(
    `INSERT INTO "Trailer" ("id","orgId","unitNumber","trailerType","nominalVehicleCapacity","updatedAt") VALUES ($1,$2,$3,'CarHauler',9,now())`,
    [id, orgId, unitNumber]
  );
}

/** The MINIMAL Trip insert — status DEFAULT 'Planning' and NULLs satisfy
 *  every Trip CHECK (F12); add NO other column. */
export async function seedTrip(pool: pg.Pool, orgId: string, id: string, tripNumber: string): Promise<void> {
  await pool.query(`INSERT INTO "Trip" ("id","orgId","tripNumber","updatedAt") VALUES ($1,$2,$3,now())`, [id, orgId, tripNumber]);
}

export interface InspectionSeed {
  id: string;
  orgId: string;
  reportNumber: string;
  level?: number;
  driverId?: string | null;
  coDriverId?: string | null;
  truckId?: string | null;
  trailerId?: string | null;
  tripId?: string | null;
  status?: string;
  inspectionDate?: string;
}

export async function seedInspection(pool: pg.Pool, s: InspectionSeed): Promise<void> {
  await pool.query(
    `INSERT INTO "RoadsideInspection"
       ("id","orgId","reportNumber","inspectionDate","level","driverId","coDriverId","truckId","trailerId","tripId","status","updatedAt")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())`,
    [
      s.id, s.orgId, s.reportNumber, s.inspectionDate ?? "2026-08-30", s.level ?? 1,
      s.driverId ?? null, s.coDriverId ?? null, s.truckId ?? null, s.trailerId ?? null, s.tripId ?? null, s.status ?? "Open",
    ]
  );
}

export async function seedViolation(
  pool: pg.Pool,
  v: { id: string; orgId: string; inspectionId: string; fineCents?: number; outOfService?: boolean; correctedAt?: string | null }
): Promise<void> {
  await pool.query(
    `INSERT INTO "RoadsideViolation" ("id","orgId","inspectionId","section","description","outOfService","unitType","fineCents","correctedAt","updatedAt")
     VALUES ($1,$2,$3,'393.75(a)(1)','Tire tread depth',$4,'Truck',$5,$6,now())`,
    [v.id, v.orgId, v.inspectionId, v.outOfService ?? false, v.fineCents ?? 0, v.correctedAt ?? null]
  );
}

/** §9.2 order: violations → inspections → trips → drivers → trucks → trailers → org. */
export async function teardownOrg(pool: pg.Pool, orgId: string): Promise<void> {
  await pool.query(`DELETE FROM "RoadsideViolation" WHERE "orgId" = $1`, [orgId]);
  await pool.query(`DELETE FROM "RoadsideInspection" WHERE "orgId" = $1`, [orgId]);
  await pool.query(`DELETE FROM "Trip" WHERE "orgId" = $1`, [orgId]);
  await pool.query(`DELETE FROM "Driver" WHERE "orgId" = $1`, [orgId]);
  await pool.query(`DELETE FROM "Truck" WHERE "orgId" = $1`, [orgId]);
  await pool.query(`DELETE FROM "Trailer" WHERE "orgId" = $1`, [orgId]);
  await pool.query(`DELETE FROM "Organization" WHERE "id" = $1`, [orgId]);
}

export async function inspectionRow(pool: pg.Pool, id: string) {
  const r = await pool.query<{
    outOfService: boolean; totalFineCents: number; status: string; city: string | null; driverId: string | null; coDriverId: string | null;
    reportNumber: string; level: number; correctedAt: Date | null; certifiedByEmail: string | null;
    certificationNote: string | null; archivedAt: Date | null; updatedAt: Date; tripId: string | null; orgId: string; reportFileKey: string | null;
  }>(`SELECT * FROM "RoadsideInspection" WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

export async function countRows(pool: pg.Pool, table: "RoadsideInspection" | "RoadsideViolation", orgId: string): Promise<number> {
  const r = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}" WHERE "orgId" = $1`, [orgId]);
  return r.rows[0].n;
}

export function jsonRequest(url: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(`http://local${url}`, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

export function ctx(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

export function vctx(id: string, violationId: string): { params: Promise<{ id: string; violationId: string }> } {
  return { params: Promise.resolve({ id, violationId }) };
}

export const VALID_VIOLATION = {
  section: "393.75(a)(1)",
  description: "Tire tread depth below 2/32 on steer axle",
  unitType: "Truck",
  outOfService: true,
  fineCents: 50000,
} as const;
