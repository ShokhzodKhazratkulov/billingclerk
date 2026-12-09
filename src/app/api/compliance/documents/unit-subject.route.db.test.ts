import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * §0.2/§8.5 — the archived-unit refusal is REACHABLE FOR THE FIRST TIME in
 * this tree: tree 1 shipped the `archivedAt: null` guard on the Truck/Trailer
 * subject-exists check (write.ts:191-203, :338-350), but with ZERO Truck/
 * Trailer catalog triples nothing could ever reach it. FLT-1's widened
 * catalog makes it live. Through the REAL route handlers (POST create, PATCH
 * archive, POST [id]/versions), auth mocked only — withOrg/prisma/write.ts
 * real, same pattern as dq-consent-gate.db.test.ts / compliance-restore.db.test.ts.
 *
 * FIXTURE DISCIPLINE: nothing is ever deleted; every test seeds its OWN
 * org/truck so cases can never collide on the truck-category partial unique.
 */
const URL = process.env.DATABASE_URL;
const RUN = `usub-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;

const ORG_A = `org-a-${RUN}`;
const ORG_B = `org-b-${RUN}`;

const session = {
  orgId: ORG_A,
  role: "admin",
  email: "admin@example.com",
  userId: `user-${RUN}`,
};
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { POST } from "./route";
import { PATCH } from "./[id]/route";
import { POST as postVersion } from "./[id]/versions/route";

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function postRequest(body: unknown) {
  return new NextRequest("http://local/api/compliance/documents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function patchRequest(id: string, body: unknown) {
  return new NextRequest(`http://local/api/compliance/documents/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function versionRequest(id: string, body: unknown) {
  return new NextRequest(`http://local/api/compliance/documents/${id}/versions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!URL)("unit-subject archived-unit refusal (§0.2/§8.5) — through the real route + real DB", () => {
  let pool: pg.Pool;
  let truckCounter = 0;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_A, `USub A ${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_B, `USub B ${RUN}`]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  async function seedTruck(orgId: string): Promise<string> {
    truckCounter += 1;
    const id = `trk-${RUN}-${truckCounter}`;
    await pool.query(
      `INSERT INTO "Truck" ("id","orgId","unitNumber","updatedAt") VALUES ($1,$2,$3,now())`,
      [id, orgId, `unit-${RUN}-${truckCounter}`]
    );
    return id;
  }

  async function complianceDocCount(truckId: string): Promise<number> {
    const rows = await pool.query<{ n: string }>(
      `SELECT count(*)::int AS n FROM "ComplianceDoc" WHERE "truckId" = $1`,
      [truckId]
    );
    return Number(rows.rows[0].n);
  }

  it("(1) POST a Truck Registration version for an active truck -> 201/200", async () => {
    const truckId = await seedTruck(ORG_A);
    const res = await POST(
      postRequest({ subjectType: "Truck", truckId, category: "Registration", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(200);
    expect(await complianceDocCount(truckId)).toBe(1);
  });

  it("(2)+(3) archiving the truck, then POSTing a NEW category for it, 404s subject-not-found and writes NOTHING (C-2: status AND row count)", async () => {
    const truckId = await seedTruck(ORG_A);
    // No route archives a unit, by design (fleet/route.ts has no PATCH/DELETE) — archive it directly.
    await pool.query(`UPDATE "Truck" SET "archivedAt" = now() WHERE id = $1`, [truckId]);

    const before = await complianceDocCount(truckId);
    const res = await POST(
      postRequest({ subjectType: "Truck", truckId, category: "AnnualInspection", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("subject-not-found");
    expect(await complianceDocCount(truckId)).toBe(before); // zero rows written, not just the status
  });

  it("(4) the KNOWN-SLOT path (POST [id]/versions) is NOT a laxer second door — archiving after a slot exists still 404s a new version", async () => {
    const truckId = await seedTruck(ORG_A);
    const createRes = await POST(
      postRequest({ subjectType: "Truck", truckId, category: "Registration", expiresOn: "2027-01-01" })
    );
    expect(createRes.status).toBe(200);
    const { doc } = await createRes.json();

    await pool.query(`UPDATE "Truck" SET "archivedAt" = now() WHERE id = $1`, [truckId]);

    const versionRes = await postVersion(versionRequest(doc.id, { expiresOn: "2028-01-01" }), ctx(doc.id));
    expect(versionRes.status).toBe(404);
    const body = await versionRes.json();
    expect(body.error).toBe("subject-not-found");
  });

  it("(5) cross-org: a truck id from org B with org A's session -> 404, never 500 (IDOR)", async () => {
    const truckIdOrgB = await seedTruck(ORG_B);
    const res = await POST(
      postRequest({ subjectType: "Truck", truckId: truckIdOrgB, category: "Registration", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(404);
    expect(await complianceDocCount(truckIdOrgB)).toBe(0);
  });

  it("the archive/restore round trip works identically for a Truck subject (mirrors compliance-restore.db.test.ts's Driver case)", async () => {
    const truckId = await seedTruck(ORG_A);
    const createRes = await POST(
      postRequest({ subjectType: "Truck", truckId, category: "Insurance", expiresOn: "2027-01-01" })
    );
    const { doc } = await createRes.json();

    const archiveRes = await PATCH(patchRequest(doc.id, { archived: true }), ctx(doc.id));
    expect(archiveRes.status).toBe(200);

    const restoreRes = await PATCH(patchRequest(doc.id, { archived: false }), ctx(doc.id));
    expect(restoreRes.status).toBe(200);
    const row = await pool.query(`SELECT "archivedAt" FROM "ComplianceDoc" WHERE id = $1`, [doc.id]);
    expect(row.rows[0].archivedAt).toBeNull();
  });
});
