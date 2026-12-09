import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// §8.3: the Truck/Trailer/Org extension runs through the REAL route (POST
// create, PATCH archive), auth mocked only — withOrg/prisma/write.ts real,
// same pattern as compliance-restore.db.test.ts.
const routeSession = {
  orgId: "", // set per-describe below (each mints its own org)
  role: "admin",
  email: "admin@example.com",
  userId: `user-${randomUUID().slice(0, 8)}`,
};
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => routeSession) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

/**
 * C-1 (docs/DEFECT_LOG.md:24) — the five partial-unique guards on the
 * compliance spine. Two halves, per the plan's own wording (:287-289):
 *
 * STATIC half: reads the migration SQL directly and asserts all five partial
 * indexes are declared with BOTH predicates (the subject predicate AND the
 * archivedAt/supersededAt predicate — a full-column WHERE alone is wrong,
 * see §12.2).
 *
 * EXECUTED half: against a REAL database, proves the partial index actually
 * behaves — an archived slot's category can be reused (full unique would
 * wrongly block it forever), and two concurrent "current" versions on one
 * slot collide (missing/non-partial unique would wrongly allow it).
 *
 * FIXTURE DISCIPLINE: nothing is ever deleted (dunning-event.db.test.ts:14-24
 * convention) — this run mints its own RUN-scoped org/driver and every
 * assertion is scoped to it.
 */
import { NextRequest } from "next/server";
import { POST as postDocument } from "@/app/api/compliance/documents/route";
import { PATCH as patchDocument } from "@/app/api/compliance/documents/[id]/route";

function routeCtx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function postRouteRequest(body: unknown) {
  return new NextRequest("http://local/api/compliance/documents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function patchRouteRequest(id: string, body: unknown) {
  return new NextRequest(`http://local/api/compliance/documents/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const URL = process.env.DATABASE_URL;
const RUN = `cpu-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;

const MIGRATIONS_DIR = join(process.cwd(), "prisma/migrations");

function latestMigrationSql(needle: string): string {
  const folders = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  let found: string | null = null;
  for (const folder of folders) {
    const path = join(MIGRATIONS_DIR, folder, "migration.sql");
    let sql: string;
    try {
      sql = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (sql.includes(needle)) found = sql;
  }
  if (!found) throw new Error(`No migration mentions ${needle}`);
  return found;
}

function stripSqlComments(sql: string): string {
  return sql.replace(/--.*$/gm, "");
}

describe("compliance partial uniques — STATIC (migration SQL)", () => {
  const sql = stripSqlComments(latestMigrationSql("ComplianceDoc_driver_category_active_key"));

  it.each([
    ["ComplianceDoc_driver_category_active_key", `WHERE "archivedAt" IS NULL AND "subjectType" = 'Driver'`],
    ["ComplianceDoc_truck_category_active_key", `WHERE "archivedAt" IS NULL AND "subjectType" = 'Truck'`],
    ["ComplianceDoc_trailer_category_active_key", `WHERE "archivedAt" IS NULL AND "subjectType" = 'Trailer'`],
    ["ComplianceDoc_org_category_active_key", `WHERE "archivedAt" IS NULL AND "subjectType" = 'Org'`],
  ])("%s is declared with both predicates", (indexName, predicate) => {
    const marker = `CREATE UNIQUE INDEX "${indexName}"`;
    const start = sql.indexOf(marker);
    expect(start, `${indexName} not found`).toBeGreaterThan(-1);
    const clause = sql.slice(start, sql.indexOf(";", start));
    expect(clause.replace(/\s+/g, " ")).toContain(predicate);
  });

  it("ComplianceDocVersion_doc_current_key is declared with the supersededAt predicate", () => {
    const marker = `CREATE UNIQUE INDEX "ComplianceDocVersion_doc_current_key"`;
    const start = sql.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    const clause = sql.slice(start, sql.indexOf(";", start));
    expect(clause.replace(/\s+/g, " ")).toContain(`WHERE "supersededAt" IS NULL`);
  });
});

describe.skipIf(!URL)("compliance partial uniques — EXECUTED (real Postgres)", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    pool.on("connect", (client) => {
      void client.query(`SET app.current_org = '${ORG_ID}'`);
    });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `CPU ${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`,
      [DRIVER_ID, ORG_ID, `Driver ${RUN}`]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("(i) archiving a Driver/CDL slot and re-creating the same category SUCCEEDS — the C-1 assertion", async () => {
    const doc1 = `doc1-${RUN}`;
    const doc2 = `doc2-${RUN}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Document','CDL',now())`,
      [doc1, ORG_ID, DRIVER_ID]
    );
    await pool.query(`UPDATE "ComplianceDoc" SET "archivedAt" = now() WHERE id = $1`, [doc1]);
    // A FULL unique would raise 23505 here; the partial predicate excludes
    // the now-archived row, so this succeeds.
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
         VALUES ($1,$2,'Driver',$3,'Document','CDL',now())`,
        [doc2, ORG_ID, DRIVER_ID]
      )
    ).resolves.toBeDefined();
  });

  it("(ii) two versions on one slot both with supersededAt NULL RAISES 23505 on ComplianceDocVersion_doc_current_key", async () => {
    const docId = `doc3-${RUN}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Document','MedicalCard',now())`,
      [docId, ORG_ID, DRIVER_ID]
    );
    await pool.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,'Document', now() + interval '30 days')`,
      [`v1-${RUN}`, ORG_ID, docId]
    );
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
         VALUES ($1,$2,$3,'Document', now() + interval '60 days')`,
        [`v2-${RUN}`, ORG_ID, docId]
      )
    ).rejects.toThrow(/ComplianceDocVersion_doc_current_key/);
  });

  it("(iii) the same archive-then-recreate succeeds for an Org slot against ComplianceDoc_org_category_active_key", async () => {
    const doc1 = `orgdoc1-${RUN}`;
    const doc2 = `orgdoc2-${RUN}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","docClass","category","updatedAt")
       VALUES ($1,$2,'Org','Filing','MCCertificate',now())`,
      [doc1, ORG_ID]
    );
    await pool.query(`UPDATE "ComplianceDoc" SET "archivedAt" = now() WHERE id = $1`, [doc1]);
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","docClass","category","updatedAt")
         VALUES ($1,$2,'Org','Filing','MCCertificate',now())`,
        [doc2, ORG_ID]
      )
    ).resolves.toBeDefined();
  });
});

/**
 * §8.3 extension — FLT-1/SAF-3's Truck/Trailer/Org partial uniques, through
 * the REAL route (not a raw insert): archive → re-create → succeeds; a
 * second ACTIVE one → 409. Both predicates (subject + archivedAt) are what
 * this proves in combination with the DB-level test above; the falsification
 * that shows BOTH are load-bearing (dropping one subject clause collides
 * archived-Truck with active-Trailer) lives in FALSIFICATION-RECEIPTS.md.
 */
describe.skipIf(!URL)("compliance partial uniques — Truck/Trailer/Org, through the real route (§8.3 extension)", () => {
  let pool: pg.Pool;
  const ORG_ID = `org-cpu-route-${RUN}`;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    routeSession.orgId = ORG_ID;
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `CPU route ${RUN}`]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("Truck: create a Registration slot, archive it, re-create SUCCEEDS, a second active one 409s", async () => {
    const truckId = `trk-cpu-${RUN}`;
    await pool.query(
      `INSERT INTO "Truck" ("id","orgId","unitNumber","updatedAt") VALUES ($1,$2,$3,now())`,
      [truckId, ORG_ID, `unit-cpu-${RUN}`]
    );
    const createRes = await postDocument(
      postRouteRequest({ subjectType: "Truck", truckId, category: "Registration", expiresOn: "2027-01-01" })
    );
    expect(createRes.status).toBe(200);
    const { doc: firstDoc } = await createRes.json();

    const archiveRes = await patchDocument(patchRouteRequest(firstDoc.id, { archived: true }), routeCtx(firstDoc.id));
    expect(archiveRes.status).toBe(200);

    // The partial predicate (WHERE archivedAt IS NULL AND subjectType='Truck')
    // releases the category — a fresh upload mints a second, independent slot.
    const recreateRes = await postDocument(
      postRouteRequest({ subjectType: "Truck", truckId, category: "Registration", expiresOn: "2028-01-01" })
    );
    expect(recreateRes.status).toBe(200);
    const { doc: secondDoc } = await recreateRes.json();
    expect(secondDoc.id).not.toBe(firstDoc.id);

    // Restoring the archived first slot now collides with the second's
    // active partial-unique row — 409, never a 500.
    const restoreRes = await patchDocument(patchRouteRequest(firstDoc.id, { archived: false }), routeCtx(firstDoc.id));
    expect(restoreRes.status).toBe(409);
    const body = await restoreRes.json();
    expect(body.error).toBe("category-active");
  });

  it("Trailer: create an Insurance slot, archive it, re-create SUCCEEDS, restoring the old one 409s", async () => {
    const trailerId = `trl-cpu-${RUN}`;
    await pool.query(
      `INSERT INTO "Trailer" ("id","orgId","unitNumber","trailerType","nominalVehicleCapacity","updatedAt")
       VALUES ($1,$2,$3,'CarHauler',9,now())`,
      [trailerId, ORG_ID, `tr-cpu-${RUN}`]
    );
    const createRes = await postDocument(
      postRouteRequest({ subjectType: "Trailer", trailerId, category: "Insurance", expiresOn: "2027-01-01" })
    );
    expect(createRes.status).toBe(200);
    const { doc: firstDoc } = await createRes.json();

    const archiveRes = await patchDocument(patchRouteRequest(firstDoc.id, { archived: true }), routeCtx(firstDoc.id));
    expect(archiveRes.status).toBe(200);

    const recreateRes = await postDocument(
      postRouteRequest({ subjectType: "Trailer", trailerId, category: "Insurance", expiresOn: "2028-01-01" })
    );
    expect(recreateRes.status).toBe(200);
    const { doc: secondDoc } = await recreateRes.json();
    expect(secondDoc.id).not.toBe(firstDoc.id);

    const restoreRes = await patchDocument(patchRouteRequest(firstDoc.id, { archived: false }), routeCtx(firstDoc.id));
    expect(restoreRes.status).toBe(409);
    const body = await restoreRes.json();
    expect(body.error).toBe("category-active");
  });

  it("Org (SAF-3's own C-1 item): create a UCR registration, archive it, re-create SUCCEEDS, a second active one 409s", async () => {
    const createRes = await postDocument(
      postRouteRequest({ subjectType: "Org", category: "UCR", expiresOn: "2027-01-01" })
    );
    expect(createRes.status).toBe(200);
    const { doc: firstDoc } = await createRes.json();

    const archiveRes = await patchDocument(patchRouteRequest(firstDoc.id, { archived: true }), routeCtx(firstDoc.id));
    expect(archiveRes.status).toBe(200);

    const recreateRes = await postDocument(
      postRouteRequest({ subjectType: "Org", category: "UCR", expiresOn: "2028-01-01" })
    );
    expect(recreateRes.status).toBe(200);
    const { doc: secondDoc } = await recreateRes.json();
    expect(secondDoc.id).not.toBe(firstDoc.id);

    const restoreRes = await patchDocument(patchRouteRequest(firstDoc.id, { archived: false }), routeCtx(firstDoc.id));
    expect(restoreRes.status).toBe(409);
    const body = await restoreRes.json();
    expect(body.error).toBe("category-active");
  });
});
