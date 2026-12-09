import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * C-2 (docs/DEFECT_LOG.md:52) — the server-enforced consent gate, through the
 * REAL route handler (import POST from the route module; hand it a real
 * NextRequest). Auth is mocked (the pattern
 * src/app/api/drivers/documents/route.test.ts:1-55 uses); `withOrg` and
 * `prisma` are REAL — this is the "no row written" guarantee the app-layer
 * mock-only route tests structurally cannot prove.
 *
 * FIXTURE DISCIPLINE: nothing is ever deleted; every test seeds its OWN
 * driver so concurrent/sequential test cases can never collide on the
 * per-category partial unique.
 */
const URL = process.env.DATABASE_URL;
const RUN = `dcg-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;

const session = {
  orgId: ORG_ID,
  role: "admin",
  email: "admin@example.com",
  userId: `user-${RUN}`,
};
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { POST } from "./route";

function postRequest(body: unknown) {
  return new NextRequest("http://local/api/compliance/documents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!URL)("dq-consent-gate (C-2) — through the real route + real DB", () => {
  let pool: pg.Pool;
  let driverCounter = 0;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `DCG ${RUN}`]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  async function seedDriver(): Promise<string> {
    driverCounter += 1;
    const id = `drv-${RUN}-${driverCounter}`;
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`,
      [id, ORG_ID, `Driver ${RUN}-${driverCounter}`]
    );
    return id;
  }

  async function complianceCounts(driverId: string) {
    const docs = await pool.query(
      `SELECT count(*)::int AS n FROM "ComplianceDoc" WHERE "orgId" = $1 AND "driverId" = $2`,
      [ORG_ID, driverId]
    );
    const versions = await pool.query(
      `SELECT count(*)::int AS n FROM "ComplianceDocVersion" v
         JOIN "ComplianceDoc" d ON d.id = v."docId"
        WHERE v."orgId" = $1 AND d."driverId" = $2`,
      [ORG_ID, driverId]
    );
    return { docs: docs.rows[0].n, versions: versions.rows[0].n };
  }

  it("POSTing an MVR version with NO MvrConsent slot at all 422s with missing-consent and writes NOTHING", async () => {
    const driverId = await seedDriver();
    const before = await complianceCounts(driverId);
    const res = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MVR", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe("missing-consent");
    expect(await complianceCounts(driverId)).toEqual(before);
  });

  it("attempting to POST an MvrConsent version with no signedOn is refused BEFORE any row is written (L4-F2/B1/B5) — 'exists but unsigned' can no longer happen at all", async () => {
    const driverId = await seedDriver();
    const before = await complianceCounts(driverId);
    // MvrConsent is an Agreement: B5's zod refine on complianceDocCreateSchema
    // refuses this at the wire boundary (400) before the request even reaches
    // write.ts's STEP 1 (which would ALSO refuse it, 422 signature-required,
    // for a caller that skips zod entirely — see write.test.ts /
    // validation.test.ts for that layer). Either way, the OLD scenario this
    // test named ("a consent row exists with signedOn NULL") can no longer be
    // reached through the app at all.
    const consentRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MvrConsent" })
    );
    expect(consentRes.status).toBe(400);
    expect(await complianceCounts(driverId)).toEqual(before);
  });

  it("an unsigned Agreement version can no longer be PERSISTED AT ALL, even by raw SQL (A3) — the gate's 'row exists but unsigned' branch is now backed by an unreachable state", async () => {
    const driverId = await seedDriver();
    const docId = `${RUN}_unsigned_consent_doc`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Agreement','MvrConsent',now())`,
      [docId, ORG_ID, driverId]
    );
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","signedOn")
         VALUES ($1,$2,$3,'Agreement', NULL)`,
        [`${RUN}_unsigned_consent_ver`, ORG_ID, docId]
      )
    ).rejects.toThrow(/ComplianceDocVersion_agreement_signed_check/);
  });

  it("after a SIGNED consent exists, the MVR POST succeeds — exactly one new slot + one new version", async () => {
    const driverId = await seedDriver();
    const signRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MvrConsent", signedOn: "2026-01-01" })
    );
    expect(signRes.status).toBe(200);
    const before = await complianceCounts(driverId);
    const mvrRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MVR", expiresOn: "2027-01-01" })
    );
    expect(mvrRes.status).toBe(200);
    const after = await complianceCounts(driverId);
    expect(after.docs).toBe(before.docs + 1);
    expect(after.versions).toBe(before.versions + 1);
  });

  it("a category with NO consent requirement (CDL) never consults the consent gate", async () => {
    const driverId = await seedDriver();
    const res = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "CDL", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(200);
  });
});
