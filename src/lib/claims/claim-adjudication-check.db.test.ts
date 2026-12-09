import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { insertClaimRow, seedClaimEvidenceFixture, teardownClaimEvidenceFixture, type ClaimEvidenceFixtureIds } from "./claim-db-fixtures";

/**
 * §8.2 — C-5 held by the DATABASE. Raw statements a future writer might
 * issue are refused by the CHECKs: Approved with a null approvedAmountCents,
 * Open with a non-null one, Voided without voidedAt, a negative ledger
 * magnitude, an unknown direction, an inspection cited without its load.
 * Falsify: drop Claim_adjudication_check on the test DB → the first UPDATE succeeds.
 */
const URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const RUN = `adj_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe.skipIf(!URL)("Claim CHECK constraints (C-5 / C-24 in the DB)", () => {
  let owner: pg.Client;
  let ids: ClaimEvidenceFixtureIds;
  const claimId = `${RUN}_claim`;
  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedClaimEvidenceFixture(owner, RUN);
    await insertClaimRow(owner, ids, { id: claimId, claimNumber: "CLM-202608-0001" });
  });
  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [ids.org]);
    await owner.end();
  });

  it("Approved with approvedAmountCents NULL → 23514 Claim_adjudication_check", async () => {
    await expect(owner.query(`UPDATE "Claim" SET status = 'Approved' WHERE id = $1`, [claimId])).rejects.toMatchObject({ code: "23514", constraint: "Claim_adjudication_check" });
  });

  it("Open with approvedAmountCents = 100 → 23514 Claim_adjudication_check", async () => {
    await expect(owner.query(`UPDATE "Claim" SET "approvedAmountCents" = 100 WHERE id = $1`, [claimId])).rejects.toMatchObject({ code: "23514", constraint: "Claim_adjudication_check" });
  });

  it("Denied is an adjudication at 0 — accepted; then Voided without voidedAt → 23514 Claim_void_check", async () => {
    await expect(owner.query(`UPDATE "Claim" SET status = 'Denied', "approvedAmountCents" = 0 WHERE id = $1`, [claimId])).resolves.toMatchObject({ rowCount: 1 });
    await expect(owner.query(`UPDATE "Claim" SET status = 'Voided' WHERE id = $1`, [claimId])).rejects.toMatchObject({ code: "23514", constraint: "Claim_void_check" });
    await expect(owner.query(`UPDATE "Claim" SET status = 'Denied', "approvedAmountCents" = 0 WHERE id = $1`, [claimId])).resolves.toMatchObject({ rowCount: 1 });
  });

  it("an unknown status / claimType is refused by the vocabulary CHECKs", async () => {
    // An unknown status trips BOTH the vocabulary CHECK and the adjudication
    // CHECK (no arm admits it); Postgres names whichever it evaluates first.
    await expect(owner.query(`UPDATE "Claim" SET status = 'Paid' WHERE id = $1`, [claimId])).rejects.toMatchObject({ code: "23514", constraint: expect.stringMatching(/^Claim_(status|adjudication)_check$/) });
    await expect(owner.query(`UPDATE "Claim" SET "claimType" = 'Bogus' WHERE id = $1`, [claimId])).rejects.toMatchObject({ code: "23514", constraint: "Claim_claimType_check" });
  });

  it("ClaimCost: amountCents = -1 → 23514; direction 'Refund' → 23514; void without reason → 23514", async () => {
    const insert = (id: string, amount: number, direction: string) =>
      owner.query(`INSERT INTO "ClaimCost" (id, "orgId", "claimId", category, direction, "amountCents", description) VALUES ($1, $2, $3, 'Repair', $4, $5, 'x')`, [id, ids.org, claimId, direction, amount]);
    await expect(insert(`${RUN}_k1`, -1, "Cost")).rejects.toMatchObject({ code: "23514", constraint: "ClaimCost_amount_check" });
    await expect(insert(`${RUN}_k2`, 100, "Refund")).rejects.toMatchObject({ code: "23514", constraint: "ClaimCost_direction_check" });
    await expect(insert(`${RUN}_k3`, 100, "Cost")).resolves.toMatchObject({ rowCount: 1 });
    await expect(owner.query(`UPDATE "ClaimCost" SET "voidedAt" = now() WHERE id = $1`, [`${RUN}_k3`])).rejects.toMatchObject({ code: "23514", constraint: "ClaimCost_void_check" });
  });

  it("an inspectionId with a NULL loadId → 23514 Claim_evidence_check", async () => {
    await expect(
      owner.query(
        `INSERT INTO "Claim" (id, "orgId", "claimNumber", "claimType", status, "reportedDate", "inspectionId", "updatedAt") VALUES ($1, $2, 'CLM-202608-0099', 'CargoDamage', 'Open', now(), $3, now())`,
        [`${RUN}_ev`, ids.org, ids.inspection]
      )
    ).rejects.toMatchObject({ code: "23514", constraint: "Claim_evidence_check" });
  });

  it("ClaimDamageLink: an unknown phase → 23514 ClaimDamageLink_phase_check", async () => {
    await expect(
      owner.query(`INSERT INTO "ClaimDamageLink" (id, "orgId", "claimId", "damageId", phase, "damageCodeSnapshot") VALUES ($1, $2, $3, $4, 'Transit', 'S')`, [`${RUN}_l1`, ids.org, claimId, ids.deliveryMark])
    ).rejects.toMatchObject({ code: "23514", constraint: "ClaimDamageLink_phase_check" });
  });
});
