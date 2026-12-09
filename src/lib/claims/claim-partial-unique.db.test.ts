import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { insertClaimRow, seedClaimEvidenceFixture, teardownClaimEvidenceFixture, type ClaimEvidenceFixtureIds } from "./claim-db-fixtures";

/**
 * §8.1 — C-1. Static half: the migration declares the two PARTIAL uniques.
 * Executed half: a voided claim frees its number; two LIVE rows with the
 * same number collide (23505); two rows with the same createRequestId
 * collide; two rows with NULL createRequestId do not.
 * Route the defect takes: a "simplify to @@unique([orgId, claimNumber])"
 * refactor. Falsify: drop the WHERE on the active index → (i) raises 23505.
 */
const URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const RUN = `pu_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe.skipIf(!URL)("Claim partial uniques (C-1)", () => {
  let owner: pg.Client;
  let ids: ClaimEvidenceFixtureIds;
  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedClaimEvidenceFixture(owner, RUN);
  });
  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [ids.org]);
    await owner.end();
  });

  it("static: the migration declares both partial predicates (comment-stripped)", () => {
    const sql = stripSqlComments(readFileSync(join(process.cwd(), "prisma/migrations/20260830100000_claims_spine/migration.sql"), "utf8"));
    expect(sql).toMatch(/CREATE UNIQUE INDEX "Claim_orgId_claimNumber_active_key"\s+ON public\."Claim"\("orgId", "claimNumber"\)\s+WHERE "voidedAt" IS NULL/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX "Claim_orgId_createRequestId_key"\s+ON public\."Claim"\("orgId", "createRequestId"\)\s+WHERE "createRequestId" IS NOT NULL/);
  });

  it("(i) a voided claim frees its number: a second CLM-202608-0001 inserts after the first is voided", async () => {
    await insertClaimRow(owner, ids, { id: `${RUN}_c1`, claimNumber: "CLM-202608-0001", status: "Voided", voidedAt: new Date(), voidReason: "x" });
    await expect(insertClaimRow(owner, ids, { id: `${RUN}_c2`, claimNumber: "CLM-202608-0001" })).resolves.toBeUndefined();
  });

  it("(ii) two LIVE rows with the same number → 23505 on Claim_orgId_claimNumber_active_key", async () => {
    await expect(insertClaimRow(owner, ids, { id: `${RUN}_c3`, claimNumber: "CLM-202608-0001" })).rejects.toMatchObject({
      code: "23505",
      constraint: "Claim_orgId_claimNumber_active_key",
    });
  });

  it("(iii) same createRequestId → 23505; two NULL createRequestIds coexist", async () => {
    const rid = "7c9f3d2e-1a4b-4c8d-9e0f-123456789abc";
    await insertClaimRow(owner, ids, { id: `${RUN}_r1`, claimNumber: "CLM-202608-0010", createRequestId: rid });
    await expect(insertClaimRow(owner, ids, { id: `${RUN}_r2`, claimNumber: "CLM-202608-0011", createRequestId: rid })).rejects.toMatchObject({
      code: "23505",
      constraint: "Claim_orgId_createRequestId_key",
    });
    await expect(insertClaimRow(owner, ids, { id: `${RUN}_n1`, claimNumber: "CLM-202608-0012", createRequestId: null })).resolves.toBeUndefined();
    await expect(insertClaimRow(owner, ids, { id: `${RUN}_n2`, claimNumber: "CLM-202608-0013", createRequestId: null })).resolves.toBeUndefined();
  });
});
