import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { CLAIM_LIVE_STATUSES } from "@/lib/claims/claim-kinds";
import { createClaim, type ClaimActor } from "@/lib/claims/claim";
import { withOrg } from "@/lib/with-org";
import {
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../../tests/helpers/accident-db";
import { seedCargoClaims } from "./seed-cargo-claim";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accseedrace_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

/**
 * The two transactions deliberately enter through different public writers.
 * Whichever takes the inspection's Order lock first owns the live citation;
 * the loser must observe it after the lock and return/skip, never mint a
 * second live Claim. This is a real PostgreSQL race, not a mocked schedule.
 */
describe.skipIf(!URL)("seed-vs-ordinary-create inspection race", () => {
  let owner: pg.Client;
  let ids: AccidentFixtureIds;
  let actor: ClaimActor;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedAccidentFixture(owner, RUN, {
      occurredOn: "2026-08-22",
    });
    actor = {
      session: {
        orgId: ids.org,
        role: "dispatcher",
        email: "dispatcher@example.test",
        userId: `user_${RUN}`,
      },
      route: "test.accident.seed-race",
    };
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  it("leaves exactly one live claim citing the inspection", async () => {
    const [seeded, ordinary] = await Promise.all([
      withOrg(ids.org, (tx) =>
        seedCargoClaims(tx, ids.org, ids.accident, 0, actor)
      ),
      withOrg(ids.org, (tx) =>
        createClaim(
          tx,
          ids.org,
          {
            requestId: randomUUID(),
            claimType: "CargoDamage",
            loadId: ids.load,
            inspectionId: ids.inspection,
            claimedAmountCents: 0,
          },
          actor
        )
      ),
    ]);

    expect(seeded.ok).toBe(true);
    expect(
      ordinary.ok || ordinary.refusal.code === "inspection-cited-by-claim"
    ).toBe(true);

    const rows = await owner.query<{ id: string }>(
      `SELECT id
         FROM "Claim"
        WHERE "orgId" = $1
          AND "inspectionId" = $2
          AND status = ANY($3::text[])`,
      [ids.org, ids.inspection, [...CLAIM_LIVE_STATUSES]]
    );
    expect(rows.rows).toHaveLength(1);

    if (!seeded.ok) return;
    const accountedClaimIds = [
      ...seeded.created.map((claim) => claim.claimId),
      ...seeded.existing.map((claim) => claim.claimId),
      ...seeded.skipped.flatMap((entry) =>
        entry.claimId ? [entry.claimId] : []
      ),
      ...(ordinary.ok ? [ordinary.claim.id] : []),
    ];
    expect(accountedClaimIds).toContain(rows.rows[0].id);
  });
});
