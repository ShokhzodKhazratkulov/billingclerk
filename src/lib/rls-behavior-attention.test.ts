import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * RLS BEHAVIOR proof for the (now ARCHIVED) Needs Attention tables —
 * `NeedsAttentionItemArchive`, `AttentionCommandArchive`, `AgentRun`
 * (plan section 6.5, Phase 1 hard gate in section 15).
 *
 * R11 REPOINTED THE NAMES AND KEPT EVERY ASSERTION. Owner ruling D13: the
 * archive stays tenant-isolated UNCONDITIONALLY, because "an archive read path
 * that drops RLS is a cross-tenant read of every money decision ever made."
 * Frozen history is exactly the data whose isolation is worth proving
 * BEHAVIOURALLY, on a real NOBYPASSRLS role, rather than assuming.
 *
 * NOTE ON THE WRITES BELOW: the fixture seeds and cleans rows through the test
 * owner connection. The isolation probes then run as the NOBYPASSRLS app role.
 * The two archives have SELECT-only RLS policies plus a role-level REVOKE;
 * `AgentRun` deliberately keeps its writable tenant policy because it remains
 * the live liveness clock.
 *
 * Split out of `rls-behavior.test.ts` for the 600-LOC ceiling; it keeps that
 * file's conventions exactly: OWNER_URL from DATABASE_URL, APP_URL from
 * RLS_APP_DATABASE_URL, and `describe.skipIf` so a DB-less developer or an
 * owner-only pipeline skips cleanly instead of failing.
 *
 * This file proves the policies BEHAVE, against real rows through a real
 * NOBYPASSRLS role. The sibling `rls-behavior-attention-ddl.test.ts` proves
 * they are DECLARED as specified (FORCE RLS, exact policy expressions,
 * composite-FK shape, RESTRICT, tenant-scoped unique indexes) — facts a
 * behavior test structurally CANNOT see, because the app role is not the table
 * owner and therefore cannot observe FORCE at all.
 *
 * WHY THE ROLE MATTERS MORE THAN THE ASSERTIONS
 * ---------------------------------------------
 * A SUPERUSER BYPASSES RLS UNCONDITIONALLY, and `FORCE ROW LEVEL SECURITY`
 * only subjects the table OWNER. Measured on the live fixture database, the
 * owner connection scoped to org A happily ran `UPDATE "AgentRun" ... WHERE
 * id = <org B's run>` and reported `UPDATE 1`. So a probe run as superuser
 * proves NOTHING — it would show cross-tenant rows and accept cross-tenant
 * writes on a perfectly-policied table. Every denial below therefore runs on
 * the APP connection, and the first test asserts that connection's role is
 * genuinely NOSUPERUSER + NOBYPASSRLS. If that guard ever goes green under a
 * superuser login, the rest of this file is worthless.
 *
 * WHY ARCHIVE DENIAL ACCEPTS TWO POSTGRES SHAPES
 * ----------------------------------------------
 * The freeze has two independent layers. Where the role-level REVOKE is in
 * force, every DML statement throws 42501. If a later bootstrap issues a broad
 * DML GRANT, the SELECT-only RLS policy is the backstop: INSERT still throws,
 * while UPDATE/DELETE can legally report zero affected rows because no row is
 * visible to those commands. The freeze proof accepts only those two denial
 * shapes and always reads back as owner to prove no row changed or disappeared.
 *
 * WHY A POSITIVE TEST IS PRESENT
 * ------------------------------
 * A policy of `USING (false)` would pass every denial test in this file. The
 * same-org reads distinguish "isolated" from "broken" for the archives. The
 * positive INSERT contract applies only to live `AgentRun`; archive writes are
 * intentionally impossible even for the current tenant.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

/** Unique per-run prefix: leftovers from a crashed run can never collide. */
const RUN = `rlsattn_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const ITEM_A = `${RUN}_item_a`;
const ITEM_B = `${RUN}_item_b`;
const CMD_A = `${RUN}_cmd_a`;
const CMD_B = `${RUN}_cmd_b`;
const AGENT_RUN_A = `${RUN}_run_a`;
const AGENT_RUN_B = `${RUN}_run_b`;

const GUC = "app.current_org"; // same key withOrg() sets via set_config

/** Org A owns ITEM_A, org B owns ITEM_B — the composite FK's other half. */
function itemForOrg(orgId: string): string {
  if (orgId === ORG_A) return ITEM_A;
  if (orgId === ORG_B) return ITEM_B;
  throw new Error(`no fixture item for org ${orgId}`);
}

interface TableProbe {
  table: "NeedsAttentionItemArchive" | "AttentionCommandArchive" | "AgentRun";
  idA: string;
  idB: string;
  /** A structurally valid INSERT naming an explicit orgId. */
  insertSql: string;
  insertParams: (id: string, orgId: string) => unknown[];
  /** UPDATE that tries to move an existing row into another org. */
  moveOrgSql: string;
  /** A harmless column a cross-tenant UPDATE tries to overwrite. */
  mutateSql: string;
  mutateValue: string;
  /** Read-back of that same column, to prove the other tenant is intact. */
  readMutatedSql: string;
}

const ITEM_PROBE: TableProbe = {
  table: "NeedsAttentionItemArchive",
  idA: ITEM_A,
  idB: ITEM_B,
  insertSql: `INSERT INTO "NeedsAttentionItemArchive"
      (id, "orgId", "sourceType", "sourceId", "sourceAgent", "sourceChannel",
       kind, "actionType", "entityType", "entityId", "reasonCode",
       "sourceStatus", "sourceFingerprint", "priorityRank", "priorityAt", "updatedAt")
    VALUES ($1, $2, 'verification', $3, 'verification-agent', 'agent',
            'MoneyVerification', 'confirm', 'Load', 'load-fixture',
            'amount_mismatch', 'open', 'fp-v1-fixture', 100, now(), now())`,
  insertParams: (id, orgId) => [id, orgId, `${id}_src`],
  moveOrgSql: `UPDATE "NeedsAttentionItemArchive" SET "orgId" = $1 WHERE id = $2`,
  mutateSql: `UPDATE "NeedsAttentionItemArchive" SET "reasonCode" = $1 WHERE id = $2`,
  mutateValue: "hijacked_by_other_tenant",
  readMutatedSql: `SELECT "reasonCode" AS v FROM "NeedsAttentionItemArchive" WHERE id = $1`,
};

const TABLE_PROBES: TableProbe[] = [
  ITEM_PROBE,
  {
    table: "AttentionCommandArchive",
    idA: CMD_A,
    idB: CMD_B,
    // The itemId is the TARGET org's own item, so the composite FK is
    // satisfied, so a constraint error cannot masquerade as RLS enforcement.
    insertSql: `INSERT INTO "AttentionCommandArchive"
        (id, "orgId", "itemId", "requestId", "payloadHash", decision,
         "expectedVersion", "expectedFingerprint", "actorUserId", "actorChannel", "updatedAt")
      VALUES ($1, $2, $3, $4, 'payload-hash', 'approve', 1, 'fp-v1-fixture',
              'user-fixture', 'web', now())`,
    insertParams: (id, orgId) => [id, orgId, itemForOrg(orgId), `${id}_req`],
    moveOrgSql: `UPDATE "AttentionCommandArchive" SET "orgId" = $1 WHERE id = $2`,
    mutateSql: `UPDATE "AttentionCommandArchive" SET "payloadHash" = $1 WHERE id = $2`,
    mutateValue: "hijacked_by_other_tenant",
    readMutatedSql: `SELECT "payloadHash" AS v FROM "AttentionCommandArchive" WHERE id = $1`,
  },
  {
    table: "AgentRun",
    idA: AGENT_RUN_A,
    idB: AGENT_RUN_B,
    insertSql: `INSERT INTO "AgentRun"
        (id, "orgId", agent, trigger, status, "startedAt", "updatedAt")
      VALUES ($1, $2, 'verification', 'cron', 'Running', now(), now())`,
    insertParams: (id, orgId) => [id, orgId],
    moveOrgSql: `UPDATE "AgentRun" SET "orgId" = $1 WHERE id = $2`,
    mutateSql: `UPDATE "AgentRun" SET status = $1 WHERE id = $2`,
    mutateValue: "Failed",
    readMutatedSql: `SELECT status AS v FROM "AgentRun" WHERE id = $1`,
  },
];

describe.skipIf(!APP_URL || !OWNER_URL)(
  "RLS behavior — Needs Attention Phase 1 tables isolate tenants",
  () => {
    // Single clients, not pools: the GUC is per-connection.
    const owner = new pg.Client({ connectionString: OWNER_URL });
    const app = new pg.Client({ connectionString: APP_URL });

    beforeAll(async () => {
      await owner.connect();
      await app.connect();

      // Seeded through the OWNER connection, which bypasses RLS and so can
      // write BOTH orgs' rows regardless of any GUC. updatedAt has no DB
      // default (Prisma supplies it), so raw inserts pass it explicitly.
      for (const [org, item, cmd, agentRun] of [
        [ORG_A, ITEM_A, CMD_A, AGENT_RUN_A],
        [ORG_B, ITEM_B, CMD_B, AGENT_RUN_B],
      ]) {
        await owner.query(
          `INSERT INTO "Organization" (id, name, "updatedAt") VALUES ($1, $2, now())`,
          [org, `RLS attention ${org}`]
        );
        await owner.query(
          `INSERT INTO "NeedsAttentionItemArchive"
             (id, "orgId", "sourceType", "sourceId", "sourceAgent", "sourceChannel",
              kind, "actionType", "entityType", "entityId", "reasonCode",
              "sourceStatus", "sourceFingerprint", "priorityRank", "priorityAt", "updatedAt")
           VALUES ($1, $2, 'verification', $3, 'verification-agent', 'agent',
                   'MoneyVerification', 'confirm', 'Load', 'load-fixture',
                   'amount_mismatch', 'open', 'fp-v1-fixture', 100, now(), now())`,
          [item, org, `${item}_src`]
        );
        await owner.query(
          `INSERT INTO "AttentionCommandArchive"
             (id, "orgId", "itemId", "requestId", "payloadHash", decision,
              "expectedVersion", "expectedFingerprint", "actorUserId", "actorChannel", "updatedAt")
           VALUES ($1, $2, $3, $4, 'payload-hash', 'approve', 1, 'fp-v1-fixture',
                   'user-fixture', 'web', now())`,
          [cmd, org, item, `${cmd}_req`]
        );
        await owner.query(
          `INSERT INTO "AgentRun"
             (id, "orgId", agent, trigger, status, "startedAt", "updatedAt")
           VALUES ($1, $2, 'verification', 'cron', 'Running', now(), now())`,
          [agentRun, org]
        );
      }
    });

    afterAll(async () => {
      // Delete by orgId, not by an id list: every row any test in this file
      // creates belongs to ORG_A or ORG_B, so this also sweeps rows the tests
      // added. Children before parents — the item/command FK is RESTRICT, so
      // a bare Organization cascade could trip over it.
      const orgs = [[ORG_A, ORG_B]];
      await owner.query(`DELETE FROM "AttentionCommandArchive" WHERE "orgId" = ANY($1)`, orgs);
      await owner.query(`DELETE FROM "NeedsAttentionItemArchive" WHERE "orgId" = ANY($1)`, orgs);
      await owner.query(`DELETE FROM "AgentRun" WHERE "orgId" = ANY($1)`, orgs);
      await owner.query(`DELETE FROM "Organization" WHERE id = ANY($1)`, orgs);
      await owner.end();
      await app.end();
    });

    /** Scope the app session to one org, exactly as withOrg does. */
    async function scopeTo(orgId: string) {
      await app.query(`SELECT set_config($1, $2, false)`, [GUC, orgId]);
    }

    /** Clear the scope — the fail-closed floor. */
    async function clearScope() {
      await app.query(`SELECT set_config($1, '', false)`, [GUC]);
    }

    it("PRECONDITION: the app connection's role is NOSUPERUSER and NOBYPASSRLS", async () => {
      // Without this, every denial below is vacuous: a superuser bypasses RLS
      // unconditionally and FORCE RLS only ever subjects the table owner.
      const role = await app.query<{
        rolname: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(
        `SELECT rolname, rolsuper, rolbypassrls
         FROM pg_roles WHERE rolname = current_user`
      );
      expect(role.rows).toHaveLength(1);
      expect(role.rows[0].rolsuper, `role ${role.rows[0].rolname}`).toBe(false);
      expect(role.rows[0].rolbypassrls, `role ${role.rows[0].rolname}`).toBe(false);

      // Belt and braces: session_user may differ from current_user if something
      // upstream did SET ROLE. Both must be non-bypassing.
      const both = await app.query<{ n: string }>(
        `SELECT rolname AS n FROM pg_roles
         WHERE rolname IN (current_user, session_user)
           AND (rolsuper OR rolbypassrls)`
      );
      expect(both.rows.map((r) => r.n)).toEqual([]);
    });

    for (const probe of TABLE_PROBES) {
      const { table, idA, idB } = probe;

      it(`${table}: no GUC set reads zero rows (deny by default)`, async () => {
        await clearScope();
        const seen = await app.query(
          `SELECT id FROM "${table}" WHERE id = ANY($1)`,
          [[idA, idB]]
        );
        expect(seen.rows).toEqual([]);
      });

      it(`${table}: org A sees only org A, org B's row invisible (and vice versa)`, async () => {
        await scopeTo(ORG_A);
        const seenA = await app.query<{ id: string }>(
          `SELECT id FROM "${table}" WHERE id = ANY($1) ORDER BY id`,
          [[idA, idB]]
        );
        expect(seenA.rows.map((r) => r.id), table).toEqual([idA]);

        await scopeTo(ORG_B);
        const seenB = await app.query<{ id: string }>(
          `SELECT id FROM "${table}" WHERE id = ANY($1) ORDER BY id`,
          [[idA, idB]]
        );
        expect(seenB.rows.map((r) => r.id), table).toEqual([idB]);
      });

      it(`${table}: a cross-tenant INSERT is denied by the applicable RLS policy`, async () => {
        await scopeTo(ORG_A);
        await expect(
          app.query(probe.insertSql, probe.insertParams(`${RUN}_${table}_x`, ORG_B))
        ).rejects.toMatchObject({ code: "42501" });

        // And nothing landed: the owner (bypassing RLS) sees no such row.
        const landed = await owner.query(`SELECT id FROM "${table}" WHERE id = $1`, [
          `${RUN}_${table}_x`,
        ]);
        expect(landed.rows, table).toEqual([]);
      });

      it(`${table}: the app role cannot change the archive even after a broad grant`, async () => {
        // SCOPED TO THE TWO ARCHIVES. `AgentRun` is in this file's table list
        // but is deliberately NOT frozen: owner ruling D9 keeps it writable
        // BECAUSE it is the liveness clock the drought alarm reads, and a
        // rename-or-revoke there would restart that clock at zero — the exact
        // 2026-08-11 failure mode the program exists to prevent. Asserting a
        // freeze on it would therefore assert the opposite of the ruling.
        if (!table.endsWith("Archive")) return;
        await scopeTo(ORG_A);

        async function expectDenied(
          run: () => Promise<{ rowCount: number | null }>
        ) {
          try {
            const result = await run();
            // With DML privileges but no applicable RLS policy, PostgreSQL
            // filters UPDATE/DELETE to zero rows. Any positive count is a leak.
            expect(result.rowCount).toBe(0);
          } catch (error) {
            // With the defense-in-depth REVOKE, PostgreSQL refuses the verb at
            // the privilege layer. No constraint error is accepted as proof.
            expect(error).toMatchObject({ code: "42501" });
          }
        }

        const freezeId = `${RUN}_${table}_freeze`;
        await expectDenied(() =>
          app.query(probe.insertSql, probe.insertParams(freezeId, ORG_A))
        );
        const inserted = await owner.query<{ id: string }>(
          `SELECT id FROM "${table}" WHERE id = $1`,
          [freezeId]
        );
        expect(inserted.rows, table).toEqual([]);

        const before = await owner.query<{ v: string }>(probe.readMutatedSql, [idA]);
        expect(before.rows, table).toHaveLength(1);
        await expectDenied(() => app.query(probe.mutateSql, [probe.mutateValue, idA]));
        const after = await owner.query<{ v: string }>(probe.readMutatedSql, [idA]);
        expect(after.rows, table).toEqual(before.rows);

        await expectDenied(() => app.query(`DELETE FROM "${table}" WHERE id = $1`, [idA]));
        const retained = await owner.query<{ id: string }>(
          `SELECT id FROM "${table}" WHERE id = $1`,
          [idA]
        );
        expect(retained.rows.map((row) => row.id), table).toEqual([idA]);
      });
    }

    /**
     * R11 MOVED THE FK / RESTRICT / NOT-NULL PROBES to the DDL sibling.
     *
     * Every one of them needed the app role to WRITE — an insert that violates
     * the composite FK, a delete that RESTRICT refuses, an insert missing
     * `actorChannel`. The archive freeze revokes those verbs, so as behaviour
     * tests they can now only ever observe `42501` and would prove nothing
     * about the constraints they are named after.
     *
     * The constraints themselves did not stop mattering, so they are asserted
     * STRUCTURALLY instead, against `pg_constraint` — where the composite shape,
     * `ON DELETE RESTRICT` and the tenant-scoped uniques are all visible without
     * needing a row: see `rls-behavior-attention-ddl.test.ts` and R11's own
     * `src/lib/inbox/archive-schema.db.test.ts`, which asserts the FK survived
     * the rename with `confdeltype = 'r'`.
     */

    it("actorChannel NOT NULL: an INSERT that omits the channel is rejected by the database", async () => {
      // A decision path that cannot name its channel must fail on a constraint,
      // never write a NULL that later reads as a `web` decision.
      await expect(
        owner.query(
          `INSERT INTO "AttentionCommandArchive"
             (id, "orgId", "itemId", "requestId", "payloadHash", decision,
              "expectedVersion", "expectedFingerprint", "actorUserId", "updatedAt")
           VALUES ($1, $2, $3, $4, 'payload-hash', 'approve', 1, 'fp-v1-fixture',
                   'user-fixture', now())`,
          [`${RUN}_cmd_nochan`, ORG_A, ITEM_A, `${RUN}_cmd_nochan_req`]
        )
      ).rejects.toMatchObject({ code: "23502" }); // not_null_violation

      const landed = await owner.query(
        `SELECT id FROM "AttentionCommandArchive" WHERE id = $1`,
        [`${RUN}_cmd_nochan`]
      );
      expect(landed.rows).toEqual([]);
    });

    it("mcp attribution: an mcp-channel command without a client and grant is rejected", async () => {
      // C-19: attribution for a delegated credential must exist BEFORE that
      // credential can write — it cannot be reconstructed afterwards.
      await expect(
        owner.query(
          `INSERT INTO "AttentionCommandArchive"
             (id, "orgId", "itemId", "requestId", "payloadHash", decision,
              "expectedVersion", "expectedFingerprint", "actorUserId",
              "actorChannel", "updatedAt")
           VALUES ($1, $2, $3, $4, 'payload-hash', 'approve', 1, 'fp-v1-fixture',
                   'user-fixture', 'mcp', now())`,
          [`${RUN}_cmd_mcpbare`, ORG_A, ITEM_A, `${RUN}_cmd_mcpbare_req`]
        )
      ).rejects.toMatchObject({ code: "23514" }); // check_violation
    });

    it("mcp attribution: a web-channel command CARRYING a client and grant is rejected", async () => {
      // The other half of the same CHECK. Without this, a non-mcp row could
      // claim a credential it never used and poison attribution in reverse.
      await expect(
        owner.query(
          `INSERT INTO "AttentionCommandArchive"
             (id, "orgId", "itemId", "requestId", "payloadHash", decision,
              "expectedVersion", "expectedFingerprint", "actorUserId",
              "actorChannel", "actorClientId", "actorGrantId", "updatedAt")
           VALUES ($1, $2, $3, $4, 'payload-hash', 'approve', 1, 'fp-v1-fixture',
                   'user-fixture', 'web', 'client-fixture', 'grant-fixture', now())`,
          [`${RUN}_cmd_webattr`, ORG_A, ITEM_A, `${RUN}_cmd_webattr_req`]
        )
      ).rejects.toMatchObject({ code: "23514" });

      const landed = await owner.query(
        `SELECT id FROM "AttentionCommandArchive" WHERE id = ANY($1)`,
        [[`${RUN}_cmd_mcpbare`, `${RUN}_cmd_webattr`]]
      );
      expect(landed.rows).toEqual([]);
    });

    it("cross-tenant reads stay empty for every attention table at once", async () => {
      await scopeTo(ORG_B);
      const item = await app.query(
        `SELECT id FROM "NeedsAttentionItemArchive" WHERE id = $1`,
        [ITEM_A]
      );
      const cmd = await app.query(`SELECT id FROM "AttentionCommandArchive" WHERE id = $1`, [
        CMD_A,
      ]);
      const agentRun = await app.query(`SELECT id FROM "AgentRun" WHERE id = $1`, [
        AGENT_RUN_A,
      ]);
      expect(item.rows).toEqual([]);
      expect(cmd.rows).toEqual([]);
      expect(agentRun.rows).toEqual([]);
    });
  }
);
