import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { seedClaimEvidenceFixture, teardownClaimEvidenceFixture, type ClaimEvidenceFixtureIds } from "./claim-db-fixtures";

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { withOrg } from "@/lib/with-org";
import { createClaim, type ClaimActor } from "./claim";

/**
 * §8.19 — C-7. Two createClaim calls with the same requestId in SEQUENCE →
 * one row, same number, second replayed with no audit row. Two calls
 * CONCURRENTLY (two withOrg transactions racing on the insert) → exactly
 * one row, both callers return the same id, no 500 — the SAVEPOINT +
 * re-read path. The counter is bumped at most twice (a burned number is
 * legal). Falsify: remove the SAVEPOINT → the loser's transaction is
 * poisoned and the second caller throws 25P02.
 */
const URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const RUN = `idem_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe.skipIf(!URL)("createClaim idempotency (C-7)", () => {
  let owner: pg.Client;
  let sequentialIds: ClaimEvidenceFixtureIds;
  let concurrentIds: ClaimEvidenceFixtureIds;
  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    sequentialIds = await seedClaimEvidenceFixture(owner, `${RUN}_sequential`);
    concurrentIds = await seedClaimEvidenceFixture(owner, `${RUN}_concurrent`);
  });
  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [
      sequentialIds.org,
      concurrentIds.org,
    ]);
    await owner.end();
  });

  const actor = (ids: ClaimEvidenceFixtureIds): ClaimActor => ({
    session: {
      orgId: ids.org,
      userId: `u_${ids.org}`,
      email: "d@example.test",
      role: "dispatcher",
    },
    route: "test",
  });
  const input = (ids: ClaimEvidenceFixtureIds, requestId: string) => ({
    requestId,
    claimType: "CargoDamage",
    loadId: ids.load,
    inspectionId: ids.inspection,
    claimedAmountCents: 150000,
  });

  it("sequential replay: one row, same claimNumber, second call replayed with NO second audit row", async () => {
    const requestId = randomUUID();
    const ids = sequentialIds;
    const first = await withOrg(ids.org, (tx) =>
      createClaim(tx, ids.org, input(ids, requestId), actor(ids))
    );
    const second = await withOrg(ids.org, (tx) =>
      createClaim(tx, ids.org, input(ids, requestId), actor(ids))
    );
    expect(first.ok && !first.replayed).toBe(true);
    expect(second.ok && second.replayed).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.claim.id).toBe(first.claim.id);
    expect(second.claim.claimNumber).toBe(first.claim.claimNumber);
    expect(first.claim.vehicleId).toBe(ids.vehicle); // copied FROM the inspection, never trusted from the client
    const rows = await owner.query(`SELECT id FROM "Claim" WHERE "orgId" = $1 AND "createRequestId" = $2`, [ids.org, requestId]);
    expect(rows.rowCount).toBe(1);
    const audits = await owner.query(`SELECT id FROM "AuditLog" WHERE "orgId" = $1 AND action = 'claim.create' AND "entityId" = $2`, [ids.org, first.claim.id]);
    expect(audits.rowCount).toBe(1);
  });

  it("concurrent replay: two racing transactions → exactly one row, both return the same id, no 500; the counter bumped at most twice", async () => {
    const requestId = randomUUID();
    const ids = concurrentIds;
    const before = await owner.query<{ value: string }>(`SELECT value FROM "AppConfig" WHERE key LIKE $1`, [`claim_seq:%:${ids.org}`]);
    const start = Number(before.rows[0]?.value ?? "0");
    const [a, b] = await Promise.all([
      withOrg(ids.org, (tx) =>
        createClaim(tx, ids.org, input(ids, requestId), actor(ids))
      ),
      withOrg(ids.org, (tx) =>
        createClaim(tx, ids.org, input(ids, requestId), actor(ids))
      ),
    ]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.claim.id).toBe(b.claim.id);
    expect([a.replayed, b.replayed].filter(Boolean).length).toBeGreaterThanOrEqual(1);
    const rows = await owner.query(`SELECT id FROM "Claim" WHERE "orgId" = $1 AND "createRequestId" = $2`, [ids.org, requestId]);
    expect(rows.rowCount).toBe(1);
    const after = await owner.query<{ value: string }>(`SELECT value FROM "AppConfig" WHERE key LIKE $1`, [`claim_seq:%:${ids.org}`]);
    expect(Number(after.rows[0].value) - start).toBeLessThanOrEqual(2);
  });
});
