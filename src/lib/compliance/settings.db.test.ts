import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * G3/L3-F3: `updateComplianceSettingsTx` (the settings WRITE path) executed
 * in ZERO tests before this file — route.test.ts mocks
 * @/lib/compliance/settings entirely, so the raw-merge invariant
 * (settings.ts:53's `{ ...parseRawOverrides(existing?.value ?? null), ...
 * patch }`, now E3's null-deletes-the-key variant) and the cross-org
 * isolation were both unguarded. Through the REAL PATCH/GET routes + real
 * withOrg + real Prisma — only requireRole/requireOrgSession/observe are
 * mocked, matching compliance-restore.db.test.ts's convention.
 */
const URL = process.env.DATABASE_URL;
const RUN = `csettings-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_A = `org-a-${RUN}`;
const ORG_B = `org-b-${RUN}`;

const session = { orgId: ORG_A, role: "admin", email: "admin@example.com", userId: `user-${RUN}` };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { GET, PATCH } from "@/app/api/settings/compliance/route";
import { COMPLIANCE_SETTING_KEYS } from "@/lib/compliance/settings-contract";
import { listExpiringDocuments } from "@/lib/compliance-expiring";

function patchRequest(body: unknown) {
  return new NextRequest("http://local/api/settings/compliance", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function daysFromNowIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

describe.skipIf(!URL)("compliance settings write path (G3/L3-F3, real PATCH route)", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now()), ($3,$4,now(),now())`,
      [ORG_A, `Settings A ${RUN}`, ORG_B, `Settings B ${RUN}`]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  async function storedValue(orgId: string): Promise<string | null> {
    const rows = await pool.query<{ value: string }>(
      `SELECT value FROM "OrgConfig" WHERE "orgId" = $1 AND key = $2`,
      [orgId, COMPLIANCE_SETTING_KEYS.leadDaysByCategory]
    );
    return rows.rows[0]?.value ?? null;
  }

  it("PATCH then a second PATCH merges into the RAW override map — no catalog defaults baked in — and org B has NO row", async () => {
    const first = await PATCH(patchRequest({ "Driver:CDL": 10 }));
    expect(first.status).toBe(200);

    const second = await PATCH(patchRequest({ "Org:UCR": 5 }));
    expect(second.status).toBe(200);

    const raw = await storedValue(ORG_A);
    expect(raw, "the stored blob must equal exactly the two patched keys").not.toBeNull();
    expect(JSON.parse(raw!)).toEqual({ "Driver:CDL": 10, "Org:UCR": 5 });

    // Cross-org isolation: org B's PATCH never touched org A's row, and vice
    // versa — org B has zero rows for this key.
    const rawB = await storedValue(ORG_B);
    expect(rawB).toBeNull();
  });

  it("the resolved settings map (GET) reflects the stored override, and listExpiringDocuments honours it (the writer -> reader integration, not a raw INSERT)", async () => {
    const getRes = await GET();
    expect(getRes.status).toBe(200);
    const body = await getRes.json();
    expect(body.leadDaysByKey["Driver:CDL"]).toBe(10);
    expect(body.leadDaysByKey["Org:UCR"]).toBe(5);

    // R2-F4: the GET assertions above only prove the resolved MAP reflects
    // the override — they never called listExpiringDocuments, so the title's
    // "the writer -> reader integration" claim was unverified. Seed a real
    // Driver:CDL version through the SAME PATCH-written override (10 days,
    // not the 60-day catalog default) and prove the reader actually applies
    // it: a version 8 days out is due either way, so asserting `leadDays`
    // itself (not just `due`) is what proves the override — not the
    // catalog default — drove the result.
    const driverId = `drv-${RUN}`;
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","status","createdAt","updatedAt") VALUES ($1,$2,$3,'Active',now(),now())`,
      [driverId, ORG_A, `Settings CDL ${RUN}`]
    );
    const docId = `doc-${RUN}`;
    const versionId = `ver-${RUN}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Document','CDL',now())`,
      [docId, ORG_A, driverId]
    );
    await pool.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,'Document',$4)`,
      [versionId, ORG_A, docId, daysFromNowIso(8)]
    );

    const result = await listExpiringDocuments(ORG_A, { days: 30, includeInactive: false, scope: "due" });
    const cdlRow = result.rows.find((r) => r.category === "CDL");
    expect(cdlRow, JSON.stringify(result.rows)).toBeDefined();
    expect(cdlRow?.leadDays).toBe(10);
  });

  it("E3/L2-F4: a null patch value UNSETS the key — deletes it from the stored raw map", async () => {
    const unset = await PATCH(patchRequest({ "Driver:CDL": null }));
    expect(unset.status).toBe(200);

    const raw = await storedValue(ORG_A);
    expect(JSON.parse(raw!)).toEqual({ "Org:UCR": 5 });

    const getRes = await GET();
    const body = await getRes.json();
    // Back to the catalog default now that the override is gone.
    expect(body.leadDaysByKey["Driver:CDL"]).not.toBe(10);
  });
});
