import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * ArSendAuthorization — the structural guarantees, against real Postgres.
 *
 * Two things live here that nothing else in the tree can prove:
 *  1. the connection foreign key really refuses to let a mailbox be deleted out
 *     from under a live authorization — which is what makes reconcile's
 *     "absent attempt row ⇒ not-sent" arm sound rather than merely believed;
 *  2. the tenant policy really FILTERS. rls-coverage.test.ts proves the policy
 *     DDL exists, but it runs as the DB owner (which bypasses RLS), so it would
 *     stay green against a policy written to match every row.
 *
 * FIXTURE DISCIPLINE: nothing is ever deleted (P6 money triggers block teardown)
 * except the rows these tests exist to delete, and every assertion is scoped to a
 * run-owned org. @@unique([orgId]) is satisfied because each run owns its orgs.
 */
/**
 * TWO ROLES, BY DESIGN — the convention rls-behavior.test.ts established.
 *  · OWNER (DATABASE_URL): seeds fixtures for BOTH orgs and asserts the
 *    constraints. It may be a SUPERUSER locally, and a superuser bypasses even
 *    FORCE ROW LEVEL SECURITY, so it can NEVER prove a policy filters.
 *  · APP (RLS_APP_DATABASE_URL): NOBYPASSRLS — the role the server actually runs
 *    as. The two RLS assertions run here or they prove nothing.
 */
const URL = process.env.DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;
const RUN = `r2auth${process.pid}${Date.now()}${randomUUID().replace(/-/g, "").slice(0, 6)}`;
const ORG_A = `orga${RUN}`;
const ORG_B = `orgb${RUN}`;

let owner: pg.Pool;
let app: pg.Pool | null = null;

async function seedOrg(orgId: string, tag: string): Promise<void> {
  const client = await owner.connect();
  try {
    await client.query(`SET app.current_org = '${orgId}'`);
    await client.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [orgId, `R2 auth ${tag}`]
    );
    await client.query(
      `INSERT INTO "GmailConnection"
         ("id","orgId","googleAccountId","emailAddress","scopes","connectedByUserId",
          "status","accessMode","updatedAt")
       VALUES ($1,$2,$3,$4,ARRAY['https://www.googleapis.com/auth/gmail.modify'],$5,
               'Active','Everyone',now())`,
      [`conn${orgId}`, orgId, `google${orgId}`, `ar-${orgId}@jkx.test`, `user${orgId}`]
    );
    await client.query(
      `INSERT INTO "ArSendAuthorization"
         ("id","orgId","gmailConnectionId","enabled","authorizedByUserId","authorizedByEmail",
          "authorizedByRole","authorizedAt","updatedAt")
       VALUES ($1,$2,$3,true,$4,$5,'owner',now(),now())`,
      [`auth${orgId}`, orgId, `conn${orgId}`, `user${orgId}`, `owner-${orgId}@jkx.test`]
    );
  } finally {
    client.release();
  }
}

describe.skipIf(!URL)("ArSendAuthorization — the structural guarantees", () => {
  beforeAll(async () => {
    owner = new pg.Pool({ connectionString: URL, max: 6 });
    if (APP_URL) app = new pg.Pool({ connectionString: APP_URL, max: 3 });
    await seedOrg(ORG_A, "A");
    await seedOrg(ORG_B, "B");
  });
  afterAll(async () => {
    await app?.end();
    await owner?.end();
  });

  it("T16 — deleting a GmailConnection that AR is authorized on raises a FK violation", async () => {
    /**
     * The structural guard behind reconcile's absent-attempt decision. If the
     * mailbox could be hard-deleted, GmailSendAttempt's own `onDelete: Cascade`
     * would take the send ledger with it — turning a REAL send into a recorded
     * non-send, the inverse fabrication in a new costume.
     *
     * NEGATIVE CONTROL: change the FK to ON DELETE CASCADE — the delete succeeds
     * and this test fails.
     */
    const client = await owner.connect();
    try {
      await client.query(`SET app.current_org = '${ORG_A}'`);
      await expect(
        client.query(`DELETE FROM "GmailConnection" WHERE "id" = $1`, [`conn${ORG_A}`])
      ).rejects.toThrow(/ArSendAuthorization_org_connection_fkey|foreign key/i);
    } finally {
      client.release();
    }
  });

  it("B-Δ1 — the connection FK's delete action is NO ACTION, and an ORG delete cascades cleanly", async () => {
    /**
     * RESTRICT is checked IMMEDIATELY; NO ACTION defers to end-of-statement. On
     * `DELETE FROM "Organization"` Postgres cascades to GmailConnection and
     * ArSendAuthorization in UNSPECIFIED sibling order, so RESTRICT would abort a
     * legitimate org delete whenever the connection happened to go first — and
     * five live test call sites do exactly that delete
     * (rls-behavior.test.ts, rls-behavior-attention.test.ts,
     * audit-transaction.test.ts, loads-query-warning.test.ts, e2e/seed.ts).
     *
     * MEASURED HONESTY ABOUT THIS TEST'S POWER. The behavioural half below was
     * run against a deliberately-RESTRICT'd constraint and it still PASSED:
     * Postgres happened to delete the authorization first that time. Sibling
     * order is not guaranteed, which is the entire reason RESTRICT is wrong here
     * — the failure is LATENT and order-dependent, so a green behavioural run
     * does not disprove it. The catalog assertion is therefore the real guard,
     * and it is a semantic fact (confdeltype), not a name.
     *
     * NEGATIVE CONTROL (executed): ALTER the FK to RESTRICT — the catalog
     * assertion fails immediately; the behavioural half does not reliably fail.
     */
    const meta = await owner.query(
      `SELECT confdeltype FROM pg_constraint WHERE conname = 'ArSendAuthorization_org_connection_fkey'`
    );
    // 'a' = NO ACTION, 'r' = RESTRICT, 'c' = CASCADE, 'n' = SET NULL.
    expect(meta.rows[0].confdeltype).toBe("a");

    const orgC = `orgc${RUN}`;
    await seedOrg(orgC, "C");
    const client = await owner.connect();
    try {
      await client.query(`SET app.current_org = '${orgC}'`);
      await expect(
        client.query(`DELETE FROM "Organization" WHERE "id" = $1`, [orgC])
      ).resolves.toBeDefined();
      const left = await client.query(
        `SELECT 1 FROM "ArSendAuthorization" WHERE "orgId" = $1`,
        [orgC]
      );
      expect(left.rowCount).toBe(0);
    } finally {
      client.release();
    }
  });

  it("one authorization per org — a second row on the same orgId is rejected", async () => {
    // This is what removes mailbox SELECTION from the agent entirely: there is
    // never more than one row, so there is no first-by-createdAt heuristic to get
    // wrong and no "refuse when more than one" rule to forget.
    const client = await owner.connect();
    try {
      await client.query(`SET app.current_org = '${ORG_A}'`);
      await expect(
        client.query(
          `INSERT INTO "ArSendAuthorization"
             ("id","orgId","gmailConnectionId","enabled","authorizedByUserId","authorizedByEmail",
              "authorizedByRole","authorizedAt","updatedAt")
           VALUES ($1,$2,$3,true,'u2','u2@x.co','admin',now(),now())`,
          [`auth2${ORG_A}`, ORG_A, `conn${ORG_A}`]
        )
      ).rejects.toThrow(/ArSendAuthorization_org_key|duplicate key/i);
    } finally {
      client.release();
    }
  });

  it("the unknown-streak counter cannot go negative", async () => {
    const client = await owner.connect();
    try {
      await client.query(`SET app.current_org = '${ORG_A}'`);
      await expect(
        client.query(
          `UPDATE "ArSendAuthorization" SET "consecutiveUnknownSends" = -1 WHERE "orgId" = $1`,
          [ORG_A]
        )
      ).rejects.toThrow(/ArSendAuthorization_unknown_streak_nonnegative/);
    } finally {
      client.release();
    }
  });

  it.skipIf(!APP_URL)("T15 — the tenant policy actually FILTERS: org A cannot see or write org B's row", async () => {
    /**
     * rls-coverage.test.ts proves the policy EXISTS; it runs as the owner, which
     * bypasses RLS, so it can never prove the policy filters. This connection is
     * the NOBYPASSRLS app role, i.e. the role the server actually runs as.
     *
     * NEGATIVE CONTROL (executed): widen the USING clause to `true` — the SELECT
     * below returns org B's row and this test goes red.
     */
    const client = await app!.connect();
    try {
      // USING — reads are filtered.
      await client.query(`SET app.current_org = '${ORG_A}'`);
      const mine = await client.query(`SELECT "orgId" FROM "ArSendAuthorization"`);
      expect(mine.rows.every((r) => r.orgId === ORG_A)).toBe(true);
      expect(mine.rows.some((r) => r.orgId === ORG_B)).toBe(false);

      // …and org B's row is genuinely there when B's GUC is set, so the previous
      // assertion is a FILTER and not an empty table.
      await client.query(`SET app.current_org = '${ORG_B}'`);
      const theirs = await client.query(`SELECT "orgId" FROM "ArSendAuthorization"`);
      expect(theirs.rows.some((r) => r.orgId === ORG_B)).toBe(true);

      // An UPDATE aimed at org A's row from org B's GUC touches zero rows: the
      // USING clause makes it invisible to the statement.
      const crossUpdate = await client.query(
        `UPDATE "ArSendAuthorization" SET "enabled" = false WHERE "orgId" = $1`,
        [ORG_A]
      );
      expect(crossUpdate.rowCount).toBe(0);

      // WITH CHECK — an INSERT stamped with another tenant's orgId is refused
      // outright, so a compromised writer cannot plant a grant in another org.
      await expect(
        client.query(
          `INSERT INTO "ArSendAuthorization"
             ("id","orgId","gmailConnectionId","enabled","authorizedByUserId","authorizedByEmail",
              "authorizedByRole","authorizedAt","updatedAt")
           VALUES ($1,$2,$3,true,'evil','evil@x.co','owner',now(),now())`,
          [`authevil${RUN}`, ORG_A, `conn${ORG_A}`]
        )
      ).rejects.toThrow(/row-level security/i);

      // …and org A's row really was left enabled.
      await client.query(`SET app.current_org = '${ORG_A}'`);
      const still = await client.query(
        `SELECT "enabled" FROM "ArSendAuthorization" WHERE "orgId" = $1`,
        [ORG_A]
      );
      expect(still.rows[0].enabled).toBe(true);
    } finally {
      client.release();
    }
  });

  it.skipIf(!APP_URL)("an UNSET tenant GUC sees NOTHING — deny-by-default, not allow-by-default", async () => {
    const client = await app!.connect();
    try {
      await client.query(`RESET app.current_org`);
      const res = await client.query(`SELECT 1 FROM "ArSendAuthorization" LIMIT 1`);
      expect(res.rowCount).toBe(0);
    } finally {
      client.release();
    }
  });
});
