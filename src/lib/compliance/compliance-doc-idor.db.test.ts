import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * C-6 — cross-tenant isolation for the compliance spine, through REAL route
 * handlers. Three distinct IDOR shapes (audit #1's own taxonomy):
 *   1. A cross-org id returns 404, never a row and never a 403 (a 403 would
 *      CONFIRM the id exists in another tenant — a 404 does not).
 *   2. A client-supplied fileKey in a version POST is dropped at parse (the
 *      schema does not carry the field at all) — never reaches the row.
 *   3. A version whose fileKey has been hand-set OUTSIDE this org's
 *      compliance-docs namespace (a data-integrity fault, or a smuggled
 *      pointer) 404s on download AND raises captureError — defense in depth
 *      even though the row itself is correctly org-scoped.
 */
const URL = process.env.DATABASE_URL;
const RUN = `idor-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_A = `orgA-${RUN}`;
const ORG_B = `orgB-${RUN}`;
const DRIVER_A = `drvA-${RUN}`;

const { sessionRef, captureError } = vi.hoisted(() => ({
  sessionRef: { current: { orgId: "", role: "admin", email: "a@example.com", userId: "u1" } },
  captureError: vi.fn(),
}));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => sessionRef.current) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => sessionRef.current) }));
vi.mock("@/lib/observe", () => ({ captureError }));

import { NextRequest } from "next/server";
import { GET as getDoc } from "@/app/api/compliance/documents/[id]/route";
import { POST as postDoc } from "@/app/api/compliance/documents/route";
import { GET as downloadDoc } from "@/app/api/compliance/documents/download/route";

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

describe.skipIf(!URL)("compliance IDOR defenses (C-6)", () => {
  let pool: pg.Pool;
  let docIdOrgA: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now()), ($3,$4,now(),now())`,
      [ORG_A, `IDOR A ${RUN}`, ORG_B, `IDOR B ${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`,
      [DRIVER_A, ORG_A, `Driver A ${RUN}`]
    );
    docIdOrgA = `doc-${RUN}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Document','CDL',now())`,
      [docIdOrgA, ORG_A, DRIVER_A]
    );
    await pool.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,'Document', now() + interval '1 year')`,
      [`v-${RUN}`, ORG_A, docIdOrgA]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("1. Org B's session requesting Org A's docId gets 404, not 403 and not a row", async () => {
    sessionRef.current = { orgId: ORG_B, role: "admin", email: "b@example.com", userId: "u2" };
    const res = await getDoc(new NextRequest("http://local/x"), ctx(docIdOrgA));
    expect(res.status).toBe(404);
  });

  it("1b. Org A's own session CAN read it — proving the 404 above is tenancy, not a broken id", async () => {
    sessionRef.current = { orgId: ORG_A, role: "admin", email: "a@example.com", userId: "u1" };
    const res = await getDoc(new NextRequest("http://local/x"), ctx(docIdOrgA));
    expect(res.status).toBe(200);
  });

  it("2. A client-supplied fileKey in the POST body is dropped at parse — the created row's fileKey is null", async () => {
    sessionRef.current = { orgId: ORG_A, role: "admin", email: "a@example.com", userId: "u1" };
    const req = new NextRequest("http://local/api/compliance/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subjectType: "Driver",
        driverId: DRIVER_A,
        category: "MedicalCard",
        expiresOn: "2027-06-01",
        fileKey: `documents/compliance-docs/${ORG_B}/smuggled.pdf`,
      }),
    });
    const res = await postDoc(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.version.fileKey).toBeNull();

    const row = await pool.query(`SELECT "fileKey" FROM "ComplianceDocVersion" WHERE id = $1`, [
      body.version.id,
    ]);
    expect(row.rows[0].fileKey).toBeNull();
  });

  it("3. A version whose fileKey has been hand-set OUTSIDE the org's namespace 404s on download and raises captureError", async () => {
    const badVersionId = `vbad-${RUN}`;
    // supersededAt is set (not the current version) purely to avoid colliding
    // with docIdOrgA's already-current CDL version on
    // ComplianceDocVersion_doc_current_key — download doesn't care whether a
    // version is current, only that it belongs to this org's namespace.
    await pool.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn","fileKey","supersededAt")
       VALUES ($1,$2,$3,'Document', now() + interval '1 year', $4, now())`,
      [badVersionId, ORG_A, docIdOrgA, `documents/compliance-docs/${ORG_B}/private.pdf`]
    );
    sessionRef.current = { orgId: ORG_A, role: "admin", email: "a@example.com", userId: "u1" };
    const res = await downloadDoc(
      new NextRequest(`http://local/api/compliance/documents/download?versionId=${badVersionId}`)
    );
    expect(res.status).toBe(404);
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "api.compliance.documents.download.namespace" })
    );
  });
});
