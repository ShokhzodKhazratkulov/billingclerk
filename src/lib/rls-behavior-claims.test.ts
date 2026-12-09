import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { insertClaimLinkRow, insertClaimRow, seedClaimEvidenceFixture, teardownClaimEvidenceFixture } from "./claims/claim-db-fixtures";

/**
 * RLS BEHAVIOR proof for the claims spine (SAF-4a, spec §8.15) — Claim,
 * ClaimDamageLink, ClaimCost. Modeled on rls-behavior-compliance.test.ts:
 * the real NOBYPASSRLS app role (rls_app) at real rows in two orgs. Own
 * file so trees 2/3 never share a fixture.
 *
 * GATING: both URLs. Fixture rows come from the shared claims fixture module
 * (coordinator addendum 2); teardown is children-first because the claim FKs
 * RESTRICT their subjects.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const RUN = `rlsclaims_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const GUC = "app.current_org";

describe.skipIf(!APP_URL || !OWNER_URL)("RLS behavior — claims are visible only to their own org", () => {
  let owner: pg.Client;
  let app: pg.Client;
  const A = { org: "", claim: `${RUN}_a_claim`, link: `${RUN}_a_link`, cost: `${RUN}_a_cost` };
  const B = { org: "", claim: `${RUN}_b_claim`, link: `${RUN}_b_link`, cost: `${RUN}_b_cost` };
  const setOrg = (org: string) => app.query(`SELECT set_config($1, $2, false)`, [GUC, org]);

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: OWNER_URL });
    app = new pg.Client({ connectionString: APP_URL });
    await owner.connect();
    await app.connect();
    for (const [side, ids] of [[A, await seedClaimEvidenceFixture(owner, `${RUN}_a`)], [B, await seedClaimEvidenceFixture(owner, `${RUN}_b`)]] as const) {
      side.org = ids.org;
      await insertClaimRow(owner, ids, { id: side.claim, claimNumber: "CLM-202608-0001" });
      await insertClaimLinkRow(owner, ids.org, { id: side.link, claimId: side.claim, damageId: ids.deliveryMark, vehicleId: ids.vehicle, phase: "Delivery", damageCodeSnapshot: "MD" });
      await owner.query(
        `INSERT INTO "ClaimCost" (id, "orgId", "claimId", category, direction, "amountCents", description) VALUES ($1, $2, $3, 'Repair', 'Cost', 100, 'x')`,
        [side.cost, ids.org, side.claim]
      );
    }
  });

  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [A.org, B.org]);
    await owner?.end();
    await app?.end();
  });

  it("org A's session sees only A's claim, link and cost", async () => {
    await setOrg(A.org);
    expect((await app.query<{ id: string }>(`SELECT id FROM "Claim" WHERE id LIKE $1`, [`${RUN}%`])).rows.map((r) => r.id)).toEqual([A.claim]);
    expect((await app.query<{ id: string }>(`SELECT id FROM "ClaimDamageLink" WHERE id LIKE $1`, [`${RUN}%`])).rows.map((r) => r.id)).toEqual([A.link]);
    expect((await app.query<{ id: string }>(`SELECT id FROM "ClaimCost" WHERE id LIKE $1`, [`${RUN}%`])).rows.map((r) => r.id)).toEqual([A.cost]);
  });

  it("org B's session sees only B's rows; an explicit lookup of A's claim returns nothing", async () => {
    await setOrg(B.org);
    expect((await app.query<{ id: string }>(`SELECT id FROM "Claim" WHERE id LIKE $1`, [`${RUN}%`])).rows.map((r) => r.id)).toEqual([B.claim]);
    expect((await app.query(`SELECT id FROM "Claim" WHERE id = $1`, [A.claim])).rowCount).toBe(0);
    expect((await app.query(`SELECT id FROM "ClaimCost" WHERE id = $1`, [A.cost])).rowCount).toBe(0);
  });

  it("a SAME-org INSERT resolves on all three tables (GRANT + WITH CHECK together, E5/L1-F2)", async () => {
    await setOrg(A.org);
    await expect(
      app.query(
        `INSERT INTO "Claim" (id, "orgId", "claimNumber", "claimType", status, "reportedDate", "updatedAt") VALUES ($1, $2, 'CLM-202608-0002', 'Other', 'Open', now(), now())`,
        [`${RUN}_a_claim2`, A.org]
      )
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      app.query(`INSERT INTO "ClaimCost" (id, "orgId", "claimId", category, direction, "amountCents", description) VALUES ($1, $2, $3, 'Tow', 'Cost', 5, 'tow')`, [`${RUN}_a_cost2`, A.org, A.claim])
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it("WITH CHECK rejects an INSERT attributed to another org on all three tables", async () => {
    await setOrg(A.org);
    await expect(
      app.query(`INSERT INTO "Claim" (id, "orgId", "claimNumber", "claimType", status, "reportedDate", "updatedAt") VALUES ($1, $2, 'CLM-202608-0009', 'Other', 'Open', now(), now())`, [`${RUN}_smuggled`, B.org])
    ).rejects.toMatchObject({ code: "42501", message: expect.stringMatching(/row-level security/i) });
    await expect(
      app.query(`INSERT INTO "ClaimCost" (id, "orgId", "claimId", category, direction, "amountCents", description) VALUES ($1, $2, $3, 'Tow', 'Cost', 5, 'x')`, [`${RUN}_smuggled_cost`, B.org, B.claim])
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      app.query(`INSERT INTO "ClaimDamageLink" (id, "orgId", "claimId", "damageId", phase, "damageCodeSnapshot") VALUES ($1, $2, $3, $4, 'Pickup', 'S')`, [`${RUN}_smuggled_link`, B.org, B.claim, `${RUN}_b_p1`])
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("an UPDATE aimed at the other org's claim affects zero rows", async () => {
    await setOrg(A.org);
    const res = await app.query(`UPDATE "Claim" SET description = 'tampered' WHERE id = $1`, [B.claim]);
    expect(res.rowCount).toBe(0);
    const check = await owner.query<{ description: string | null }>(`SELECT description FROM "Claim" WHERE id = $1`, [B.claim]);
    expect(check.rows[0].description).toBeNull();
  });

  it("with NO org GUC set, all three tables return zero rows and no error (C-1 instance 3)", async () => {
    await app.query(`SELECT set_config($1, '', false)`, [GUC]);
    expect((await app.query(`SELECT id FROM "Claim" WHERE id LIKE $1`, [`${RUN}%`])).rowCount).toBe(0);
    expect((await app.query(`SELECT id FROM "ClaimDamageLink" WHERE id LIKE $1`, [`${RUN}%`])).rowCount).toBe(0);
    expect((await app.query(`SELECT id FROM "ClaimCost" WHERE id LIKE $1`, [`${RUN}%`])).rowCount).toBe(0);
  });
});
