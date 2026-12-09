import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * G1/L5-F1 — archive is one-way with no inverse was the finding; restoreSlot
 * is the fix. Through the REAL route handlers (POST create, PATCH
 * archive/restore), auth mocked only, `withOrg`/prisma/write.ts real.
 *
 * FIXTURE DISCIPLINE: nothing is ever deleted; every test seeds its OWN
 * driver so concurrent/sequential test cases can never collide on the
 * per-category partial unique (same convention as dq-consent-gate.db.test.ts).
 */
const URL = process.env.DATABASE_URL;
const RUN = `restore-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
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
import { PATCH } from "./[id]/route";
import { POST as postVersion } from "./[id]/versions/route";
import { restoreSlot } from "@/lib/compliance/write";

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

describe.skipIf(!URL)("archive/restore round trip (G1/L5-F1)", () => {
  let pool: pg.Pool;
  let driverCounter = 0;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `Restore ${RUN}`]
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

  it("archive then restore makes the slot ACTIVE again (archivedAt cleared)", async () => {
    const driverId = await seedDriver();
    const createRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "CDL", expiresOn: "2027-01-01" })
    );
    expect(createRes.status).toBe(200);
    const { doc } = await createRes.json();

    const archiveRes = await PATCH(patchRequest(doc.id, { archived: true }), ctx(doc.id));
    expect(archiveRes.status).toBe(200);
    const afterArchive = await pool.query(`SELECT "archivedAt" FROM "ComplianceDoc" WHERE id = $1`, [doc.id]);
    expect(afterArchive.rows[0].archivedAt).not.toBeNull();

    const restoreRes = await PATCH(patchRequest(doc.id, { archived: false }), ctx(doc.id));
    expect(restoreRes.status).toBe(200);
    const afterRestore = await pool.query(`SELECT "archivedAt" FROM "ComplianceDoc" WHERE id = $1`, [doc.id]);
    expect(afterRestore.rows[0].archivedAt).toBeNull();
  });

  it("archive, re-create the SAME category, then restoring the OLD slot 409s as category-active (not a 500)", async () => {
    const driverId = await seedDriver();
    const createRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MedicalCard", expiresOn: "2027-01-01" })
    );
    const { doc: firstDoc } = await createRes.json();

    const archiveRes = await PATCH(patchRequest(firstDoc.id, { archived: true }), ctx(firstDoc.id));
    expect(archiveRes.status).toBe(200);

    // The category is free again — a new upload mints a SECOND, independent slot.
    const recreateRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MedicalCard", expiresOn: "2028-01-01" })
    );
    expect(recreateRes.status).toBe(200);
    const { doc: secondDoc } = await recreateRes.json();
    expect(secondDoc.id).not.toBe(firstDoc.id);

    // Restoring the FIRST (archived) slot now collides with the second's
    // active partial-unique row — must be a classified 409, never a 500.
    const restoreRes = await PATCH(patchRequest(firstDoc.id, { archived: false }), ctx(firstDoc.id));
    expect(restoreRes.status).toBe(409);
    const body = await restoreRes.json();
    expect(body.error).toBe("category-active");

    // Nothing was corrupted: the first slot is still archived, the second
    // still active.
    const rows = await pool.query(
      `SELECT id, "archivedAt" FROM "ComplianceDoc" WHERE id = ANY($1) ORDER BY id`,
      [[firstDoc.id, secondDoc.id]]
    );
    expect(rows.rows.find((r) => r.id === firstDoc.id)?.archivedAt).not.toBeNull();
    expect(rows.rows.find((r) => r.id === secondDoc.id)?.archivedAt).toBeNull();
  });

  it("restoring a slot that was never archived (or a cross-org/missing id) 404s, never a silent success", async () => {
    const driverId = await seedDriver();
    const createRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "Insurance", expiresOn: "2027-01-01" })
    );
    const { doc } = await createRes.json();
    const restoreRes = await PATCH(patchRequest(doc.id, { archived: false }), ctx(doc.id));
    expect(restoreRes.status).toBe(404);
  });

  it("E1 (D-2026-0829-2, C-7 recurrence of D-2026-0804-1): a 409 category-active restore does NOT abort the caller's open transaction — one more statement in the SAME tx still succeeds", async () => {
    const pool2 = new pg.Pool({ connectionString: URL, max: 4 });
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool2) });
    try {
      const driverId = await seedDriver();
      const createRes = await POST(
        postRequest({ subjectType: "Driver", driverId, category: "Immigration", expiresOn: "2027-01-01" })
      );
      const { doc: firstDoc } = await createRes.json();
      const archiveRes = await PATCH(patchRequest(firstDoc.id, { archived: true }), ctx(firstDoc.id));
      expect(archiveRes.status).toBe(200);
      const recreateRes = await POST(
        postRequest({ subjectType: "Driver", driverId, category: "Immigration", expiresOn: "2028-01-01" })
      );
      expect(recreateRes.status).toBe(200);

      // Pre-fix (a bare catch with no SAVEPOINT), the 409 leaves the
      // transaction ABORTED: the count() below would fail with 25P02
      // instead of succeeding.
      const countAfter = await prisma.$transaction(async (tx) => {
        const result = await restoreSlot(tx, ORG_ID, firstDoc.id);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.refusal.code).toBe("category-active");
        return tx.complianceDoc.count({ where: { orgId: ORG_ID } });
      });
      expect(countAfter).toBeGreaterThan(0);
    } finally {
      await prisma.$disconnect();
      await pool2.end();
    }
  });
});

/**
 * R1-F1/R2-1 — addVersionToSlot (the G5 known-slot writer for POST
 * [id]/versions) had ZERO executing tests before this file: the sibling
 * route.test.ts mocks it entirely. These three cases drive the REAL route
 * handler through withOrg/prisma/write.ts, same fixture discipline as above
 * (own driver per test, nothing deleted).
 */
describe.skipIf(!URL)("addVersionToSlot known-slot writer (R1-F1/R2-1)", () => {
  let pool: pg.Pool;
  let driverCounter = 0;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    // Same ORG_ID as the sibling describe above (the requireRole mock's
    // session.orgId is fixed at module load for this whole file) — ON
    // CONFLICT DO NOTHING because that block's beforeAll already created it
    // when both describes run in the same process.
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())
       ON CONFLICT (id) DO NOTHING`,
      [ORG_ID, `Restore ${RUN}`]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  async function seedDriver(): Promise<string> {
    driverCounter += 1;
    const id = `drv-${RUN}-versions-${driverCounter}`;
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`,
      [id, ORG_ID, `Driver ${RUN}-versions-${driverCounter}`]
    );
    return id;
  }

  async function versionCount(docId: string): Promise<number> {
    const rows = await pool.query<{ n: string }>(
      `SELECT count(*)::int AS n FROM "ComplianceDocVersion" WHERE "docId" = $1`,
      [docId]
    );
    return Number(rows.rows[0].n);
  }

  it("(i) archiving a slot then POSTing a version 409s slot-archived, and the version count is unchanged. Falsifies write.ts:320's `AND \"archivedAt\" IS NULL` lock predicate", async () => {
    const driverId = await seedDriver();
    const createRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "CDL", expiresOn: "2027-01-01" })
    );
    expect(createRes.status).toBe(200);
    const { doc } = await createRes.json();
    expect(await versionCount(doc.id)).toBe(1);

    const archiveRes = await PATCH(patchRequest(doc.id, { archived: true }), ctx(doc.id));
    expect(archiveRes.status).toBe(200);

    const versionRes = await postVersion(versionRequest(doc.id, { expiresOn: "2028-01-01" }), ctx(doc.id));
    expect(versionRes.status).toBe(409);
    const body = await versionRes.json();
    expect(body.error).toBe("slot-archived");
    expect(await versionCount(doc.id)).toBe(1); // unchanged
  });

  it("(ii) POSTing a version on a gated MVR slot after its MvrConsent has been archived 422s missing-consent, and the count is unchanged. Falsifies write.ts:332-343's consent block", async () => {
    const driverId = await seedDriver();
    const consentRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MvrConsent", signedOn: "2026-01-01" })
    );
    expect(consentRes.status).toBe(200);
    const { doc: consentDoc } = await consentRes.json();

    const mvrRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MVR", expiresOn: "2027-01-01" })
    );
    expect(mvrRes.status).toBe(200);
    const { doc: mvrDoc } = await mvrRes.json();
    expect(await versionCount(mvrDoc.id)).toBe(1);

    const archiveRes = await PATCH(patchRequest(consentDoc.id, { archived: true }), ctx(consentDoc.id));
    expect(archiveRes.status).toBe(200);

    const versionRes = await postVersion(versionRequest(mvrDoc.id, { expiresOn: "2028-01-01" }), ctx(mvrDoc.id));
    expect(versionRes.status).toBe(422);
    const body = await versionRes.json();
    expect(body.error).toBe("missing-consent");
    expect(await versionCount(mvrDoc.id)).toBe(1); // unchanged
  });

  it("(iii) POSTing {} (no signedOn) onto an Agreement slot (MvrConsent) 422s signature-required", async () => {
    const driverId = await seedDriver();
    const createRes = await POST(
      postRequest({ subjectType: "Driver", driverId, category: "MvrConsent", signedOn: "2026-01-01" })
    );
    expect(createRes.status).toBe(200);
    const { doc } = await createRes.json();
    expect(await versionCount(doc.id)).toBe(1);

    const versionRes = await postVersion(versionRequest(doc.id, {}), ctx(doc.id));
    expect(versionRes.status).toBe(422);
    const body = await versionRes.json();
    expect(body.error).toBe("signature-required");
    expect(await versionCount(doc.id)).toBe(1); // unchanged
  });
});
