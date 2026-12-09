import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * DDL-DECLARATION proof for the (now ARCHIVED) Needs Attention tables —
 * `NeedsAttentionItemArchive`, `AttentionCommandArchive`, `AgentRun`
 * (plan section 6.5, Phase 1 hard gate in section 15).
 *
 * R11 REPOINTED THE NAMES AND KEPT EVERY ASSERTION, deliberately. Owner ruling
 * D13 is that the archive stays tenant-isolated UNCONDITIONALLY — "an archive
 * read path that drops RLS is a cross-tenant read of every money decision ever
 * made; 'it's just history' is not a mitigation." So the FORCE-RLS check, the
 * policy-EXPRESSION check and the composite-FK shape check all still bind after
 * the rename; the only thing that changed is which relation they name. Deleting
 * them because the table is frozen would remove the guard on exactly the tables
 * D13 singles out.
 *
 * `AgentRun` is in this list unchanged: D9 does NOT rename it, because health is
 * measured from those rows and a rename restarts the liveness clock at zero.
 *
 * The companion file `rls-behavior-attention.test.ts` proves the policies
 * BEHAVE, by driving a real NOBYPASSRLS role at real rows. This file proves
 * they are DECLARED as written — catalog reads only, no fixture rows.
 *
 * The split is not cosmetic. Some of these facts are invisible to a behavior
 * test on principle:
 *
 *   - `FORCE ROW LEVEL SECURITY` only subjects the table OWNER. The runtime
 *     app role is not the owner, so `NO FORCE` changes NOTHING it can observe.
 *     Measured: with FORCE removed from "AgentRun", every behavior test still
 *     passed and only this file's catalog assertion failed. Without it, an
 *     owner-privileged path (a migration, a repair script, a future job that
 *     connects as the owner) would silently read and write across tenants.
 *   - A policy NAMED `tenant_isolation` whose `qual` is `true` passes any
 *     name-only check. Asserting the EXPRESSIONS is what closes that.
 *   - The composite FK's SHAPE — `(orgId, itemId) -> (orgId, id)` — and its
 *     `ON DELETE RESTRICT` are asserted structurally, so "simplifying" the key
 *     to `itemId` alone or swapping RESTRICT for CASCADE fails immediately,
 *     without needing a row that demonstrates the leak.
 *
 * GATING: on OWNER_URL (DATABASE_URL) ALONE, following
 * `rls-coverage.test.ts` — the house model for a catalog-only suite, which
 * gates on the single URL it actually opens. This file opens exactly one
 * connection, the owner's, and never touches RLS_APP_DATABASE_URL.
 *
 * It previously gated on RLS_APP_DATABASE_URL as well, "so the two attention
 * suites run and skip as one unit". That reasoning was wrong in the direction
 * that costs coverage: every environment with DATABASE_URL but no
 * RLS_APP_DATABASE_URL silently skipped all seven catalog assertions —
 * including the FORCE ROW LEVEL SECURITY check named above as this file's
 * reason for existing — and reported success for doing so. A suite that needs
 * no app role must not be gated on one.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

/** The exact tenant expression shared by the live table and frozen archives. */
const TENANT_EXPR = `("orgId" = current_setting('app.current_org'::text, true))`;

const ATTENTION_TABLES = [
  "NeedsAttentionItemArchive",
  "AttentionCommandArchive",
  "AgentRun",
] as const;

interface PolicyExpectation {
  policyName: string;
  qual: string;
  withCheck: string | null;
  command: "ALL" | "SELECT";
}

const POLICY_EXPECTATIONS = new Map<string, PolicyExpectation>([
  [
    "NeedsAttentionItemArchive",
    {
      policyName: "tenant_isolation",
      qual: TENANT_EXPR,
      withCheck: null,
      command: "SELECT",
    },
  ],
  [
    "AttentionCommandArchive",
    {
      policyName: "tenant_isolation",
      qual: TENANT_EXPR,
      withCheck: null,
      command: "SELECT",
    },
  ],
  [
    "AgentRun",
    {
      policyName: "tenant_isolation",
      qual: TENANT_EXPR,
      withCheck: TENANT_EXPR,
      command: "ALL",
    },
  ],
]);

/**
 * Membership-guarded lookup for a table name that came out of `pg_policies` —
 * a string from the DATABASE, not a literal we wrote.
 *
 * The naive form, `EXPECTATIONS[name] ?? fallback` over a plain object, does
 * NOT guard anything: `obj["toString"]` resolves an INHERITED Function, which
 * is not nullish, so the fallback never fires and the caller silently accepts
 * a policy row for a table it holds no expectation for. A `Map` has no
 * prototype chain to inherit from, and the membership check runs BEFORE the
 * read. The prototype-key test below fails against the plain-object form.
 */
function expectedPolicyFor(tableName: string): PolicyExpectation {
  if (!POLICY_EXPECTATIONS.has(tableName)) {
    throw new Error(`unexpected attention policy row for table ${tableName}`);
  }
  const expectation = POLICY_EXPECTATIONS.get(tableName);
  if (expectation === undefined) {
    throw new Error(`missing attention policy expectation for ${tableName}`);
  }
  return expectation;
}

const PROTOTYPE_KEYS = [
  "__proto__",
  "toString",
  "constructor",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
];

// Runs with or without a database: it guards this file's own lookup, not the DB.
describe("attention policy expectation lookup", () => {
  it("rejects inherited prototype keys instead of resolving them", () => {
    for (const key of PROTOTYPE_KEYS) {
      expect(() => expectedPolicyFor(key), key).toThrow(
        /unexpected attention policy row/
      );
    }
  });

  it("returns select-only archive policies and a writable live AgentRun policy", () => {
    expect(expectedPolicyFor("NeedsAttentionItemArchive")).toEqual({
      policyName: "tenant_isolation",
      qual: TENANT_EXPR,
      withCheck: null,
      command: "SELECT",
    });
    expect(expectedPolicyFor("AttentionCommandArchive")).toEqual({
      policyName: "tenant_isolation",
      qual: TENANT_EXPR,
      withCheck: null,
      command: "SELECT",
    });
    expect(expectedPolicyFor("AgentRun")).toEqual({
      policyName: "tenant_isolation",
      qual: TENANT_EXPR,
      withCheck: TENANT_EXPR,
      command: "ALL",
    });
  });

  it("rejects a table name that is merely similar to a real one", () => {
    expect(() => expectedPolicyFor("NeedsAttentionItemArchives")).toThrow();
    expect(() => expectedPolicyFor("needsattentionitem")).toThrow();
  });
});

describe.skipIf(!OWNER_URL)(
  "RLS DDL — Needs Attention Phase 1 tables are declared as the plan specifies",
  () => {
    const owner = new pg.Client({ connectionString: OWNER_URL });

    beforeAll(async () => {
      await owner.connect();
    });

    afterAll(async () => {
      await owner.end();
    });

    it("every attention table has RLS ENABLED and FORCED", async () => {
      for (const table of ATTENTION_TABLES) {
        const rel = await owner.query<{
          relrowsecurity: boolean;
          relforcerowsecurity: boolean;
        }>(
          `SELECT c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = $1`,
          [table]
        );
        expect(rel.rows, table).toHaveLength(1);
        expect(rel.rows[0].relrowsecurity, table).toBe(true);
        // FORCE is the owner-facing half. Nothing the app role can do observes
        // it, so only this assertion can catch its removal.
        expect(rel.rows[0].relforcerowsecurity, table).toBe(true);
      }
    });

    it("each table carries exactly one tenant_isolation policy with the exact qual and with_check", async () => {
      const policies = await owner.query<{
        tablename: string;
        policyname: string;
        qual: string | null;
        with_check: string | null;
        cmd: string;
        permissive: string;
      }>(
        `SELECT tablename, policyname, qual, with_check, cmd, permissive
         FROM pg_policies
         WHERE schemaname = 'public' AND tablename = ANY($1)
         ORDER BY tablename, policyname`,
        [[...ATTENTION_TABLES]]
      );

      // Exactly one policy per table, no more: a second PERMISSIVE policy would
      // OR its way straight around tenant isolation.
      expect(policies.rows.map((r) => r.tablename).sort()).toEqual(
        [...ATTENTION_TABLES].sort()
      );

      for (const row of policies.rows) {
        // tablename came from the DATABASE; guard membership before lookup.
        const expected = expectedPolicyFor(row.tablename);
        expect(row.policyname, row.tablename).toBe(expected.policyName);
        expect(row.qual, row.tablename).toBe(expected.qual);
        expect(row.with_check, row.tablename).toBe(expected.withCheck);
        expect(row.cmd, row.tablename).toBe(expected.command);
        expect(row.permissive, row.tablename).toBe("PERMISSIVE");
      }
    });

    it("the item/command FK is composite (orgId, itemId) -> (orgId, id) with ON DELETE RESTRICT", async () => {
      const fk = await owner.query<{
        conname: string;
        confdeltype: string;
        reftable: string;
        cols: string[];
        refcols: string[];
      }>(
        // attname is `name`, not `text`; node-pg has no parser for name[], so
        // the cast is what makes these come back as real JS arrays rather than
        // the raw literal "{orgId,itemId}". (Measured — the first version of
        // this test failed on exactly that.)
        `SELECT c.conname,
                c.confdeltype,
                c.confrelid::regclass::text AS reftable,
                (SELECT array_agg(a.attname::text ORDER BY k.ord)
                   FROM unnest(c.conkey) WITH ORDINALITY k(att, ord)
                   JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.att) AS cols,
                (SELECT array_agg(a.attname::text ORDER BY k.ord)
                   FROM unnest(c.confkey) WITH ORDINALITY k(att, ord)
                   JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.att) AS refcols
         FROM pg_constraint c
         WHERE c.conrelid = 'public."AttentionCommandArchive"'::regclass
           AND c.contype = 'f'
           AND c.conname = 'AttentionCommand_item_fkey'`
      );
      expect(fk.rows).toHaveLength(1);
      expect(fk.rows[0].cols).toEqual(["orgId", "itemId"]);
      expect(fk.rows[0].refcols).toEqual(["orgId", "id"]);
      // The FK's NAME is the pre-rename one: Postgres renames the relation, not
      // its constraints. Asserted explicitly so a reader learns that rather than
      // filing a bug about it.
      expect(fk.rows[0].reftable).toBe('"NeedsAttentionItemArchive"');
      expect(fk.rows[0].confdeltype).toBe("r"); // r = RESTRICT, c would be CASCADE
    });

    it("the FK's referenced side is backed by a composite unique index on (orgId, id)", async () => {
      // Without this unique index the composite FK cannot exist at all, so this
      // is the structural reason a command can never point across tenants.
      const idx = await owner.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes
         WHERE schemaname = 'public'
           AND tablename = 'NeedsAttentionItemArchive'
           AND indexname = 'NeedsAttentionItem_orgId_id_key'`
      );
      expect(idx.rows).toHaveLength(1);
      expect(idx.rows[0].indexdef).toMatch(/UNIQUE INDEX/);
      expect(idx.rows[0].indexdef).toMatch(/\("orgId", id\)/);
    });

    it("every source identity maps to at most one projection (orgId, sourceType, sourceId)", async () => {
      // The COLUMNS are the assertion, not the index name. Measured: dropping
      // this index and recreating it under the SAME NAME on ("orgId",
      // "sourceId") — losing sourceType, so two different source TYPES sharing
      // a sourceId can no longer both project — left the whole suite 10/10
      // green. A name-only check proves nothing about the key it names, and
      // this is the only assertion of that Phase 1 hard-gate line anywhere.
      const idx = await owner.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes
         WHERE schemaname = 'public'
           AND tablename = 'NeedsAttentionItemArchive'
           AND indexname = 'NeedsAttentionItem_orgId_sourceType_sourceId_key'`
      );
      expect(idx.rows).toHaveLength(1);
      expect(idx.rows[0].indexdef).toMatch(/UNIQUE INDEX/);
      expect(idx.rows[0].indexdef).toMatch(/\("orgId", "sourceType", "sourceId"\)/);
    });

    it("request-id idempotency is unique per tenant, not globally", async () => {
      // Scoped by orgId: two tenants must be able to use the same requestId.
      const idx = await owner.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes
         WHERE schemaname = 'public'
           AND tablename = 'AttentionCommandArchive'
           AND indexname = 'AttentionCommand_orgId_requestId_key'`
      );
      expect(idx.rows).toHaveLength(1);
      expect(idx.rows[0].indexdef).toMatch(/UNIQUE INDEX/);
      expect(idx.rows[0].indexdef).toMatch(/\("orgId", "requestId"\)/);
    });

    it("orgId is NOT NULL on all three tables (a NULL orgId would match no policy and strand the row)", async () => {
      for (const table of ATTENTION_TABLES) {
        const col = await owner.query<{ is_nullable: string }>(
          `SELECT is_nullable FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'orgId'`,
          [table]
        );
        expect(col.rows, table).toHaveLength(1);
        expect(col.rows[0].is_nullable, table).toBe("NO");
      }
    });
  }
);
