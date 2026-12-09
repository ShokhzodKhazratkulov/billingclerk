import { describe, it, expect } from "vitest";
import prisma from "../db";

/**
 * THE ARCHIVE RENAME, AGAINST REAL POSTGRES (R11, owner ruling D9).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY A DATABASE TEST AND NOT A MIGRATION-TEXT TEST
 * ────────────────────────────────────────────────────────────────────────────
 * The whole argument for `ARCHIVE BY RENAME` over a backfill is a claim about
 * what `ALTER TABLE … RENAME TO` CARRIES: row-level security, the policies, the
 * foreign keys, the indexes. Every one of those is a property of the live
 * catalog, and none of them can be verified by reading the migration file —
 * the file only says `RENAME TO`. Reading it back would be the guard that
 * matches its own explaining comment.
 *
 * So this file asks `pg_catalog` the four questions the ruling actually rests on:
 *
 *  1. THE RENAME HAPPENED, BOTH WAYS. The three archive tables exist and the
 *     three old names do NOT. A migration that created new tables and left the
 *     old ones would satisfy "the archive exists" while every producer kept
 *     writing to the originals — the flip would silently not have happened.
 *  2. RLS TRAVELLED (D13, "the archive stays tenant-isolated UNCONDITIONALLY").
 *     `relrowsecurity` AND `relforcerowsecurity` are both true, and each table
 *     still carries its `tenant_isolation` policy. An archive read path that
 *     drops RLS is a cross-tenant read of every money decision ever made.
 *  3. THE FK WEB SURVIVED. `AttentionCommandArchive.item →
 *     NeedsAttentionItemArchive(orgId, id) ON DELETE RESTRICT` — the constraint
 *     that makes "an item with decision history is retained" true. Renaming both
 *     ends in ONE transaction is what preserves it with zero data transformation,
 *     and this is the assertion that proves it rather than assuming it.
 *  4. THE PARTIAL UNIQUES TRAVELLED, PREDICATE AND ALL (DEFECT_LOG C-1).
 *     Postgres does NOT rename an index with its table, so the indexes keep
 *     their pre-rename NAMES — which is fine, and is asserted here explicitly so
 *     a future reader is never surprised by it. What matters is that both are
 *     still UNIQUE, still PARTIAL, and still carry their original `WHERE`
 *     clause: a partial unique that silently became a full one would reject the
 *     next legitimate re-proposal on a table with terminal states.
 *
 * The later archive-select-only migration makes the policy itself the durable
 * freeze. The REVOKE remains defense in depth and is still wrapped in a
 * `DO` block guarded on `rls_app` existing, because `prisma migrate dev`'s
 * shadow database has no such role (the precedent is
 * `20260804120000_needs_attention_phase1/migration.sql:190-197`, which is why
 * this repo manages RLS GRANTs outside migrations). The catalog assertion can
 * now prove the invariant without depending on when that role was created:
 * all three archives expose a tenant-scoped SELECT policy and no DML policy.
 */

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;

const ARCHIVE_TABLES = [
  "AgentActionArchive",
  "NeedsAttentionItemArchive",
  "AttentionCommandArchive",
] as const;

const RETIRED_NAMES = ["AgentAction", "NeedsAttentionItem", "AttentionCommand"] as const;

d("R11 archive rename — the live catalog, not the migration text", () => {
  it("renamed all three tables, and left NONE of the old names behind", async () => {
    const rows = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
    );
    const names = new Set(rows.map((r) => r.tablename));
    for (const table of ARCHIVE_TABLES) {
      expect(names.has(table), `${table} is missing — the rename did not run`).toBe(true);
    }
    for (const retired of RETIRED_NAMES) {
      expect(
        names.has(retired),
        `${retired} still exists. Either the rename did not happen, or something ` +
          `re-created it — and a re-created legacy table is a place producers can ` +
          `silently keep writing after the flip.`
      ).toBe(false);
    }
  });

  it("KEEPS AgentRun under its own name — the liveness clock is not restarted", async () => {
    // Owner ruling D9 is explicit that `AgentRun` is NOT renamed: health is
    // MEASURED from those rows, and a rename restarts the clock at zero. For the
    // first 14 days after a rename every baseline would read "insufficient
    // sample" and the watcher would REFUSE to alarm — which is exactly the
    // 2026-08-11 intake-outage failure mode the whole program exists to prevent.
    const rows = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'AgentRun'`
    );
    expect(rows).toHaveLength(1);
  });

  it("carried FORCE RLS and the tenant_isolation policy onto every archive", async () => {
    for (const table of ARCHIVE_TABLES) {
      const [rel] = await prisma.$queryRawUnsafe<
        { relrowsecurity: boolean; relforcerowsecurity: boolean }[]
      >(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = $1`,
        table
      );
      expect(rel, `${table} not found in pg_class`).toBeDefined();
      expect(rel.relrowsecurity, `${table} lost ENABLE ROW LEVEL SECURITY`).toBe(true);
      // FORCE is the half that matters here: without it the table OWNER — which
      // is the role the app connects as in several environments — bypasses the
      // policy entirely and the isolation is decorative.
      expect(rel.relforcerowsecurity, `${table} lost FORCE ROW LEVEL SECURITY`).toBe(true);

      const policies = await prisma.$queryRawUnsafe<
        { policyname: string; cmd: string; qual: string | null; with_check: string | null }[]
      >(
        `SELECT policyname, cmd, qual, with_check
           FROM pg_policies
          WHERE schemaname = 'public' AND tablename = $1`,
        table
      );
      expect(policies, `${table} must have exactly one policy`).toHaveLength(1);
      expect(policies[0], `${table} lost its select-only tenant freeze`).toEqual({
        policyname: "tenant_isolation",
        cmd: "SELECT",
        qual: `("orgId" = current_setting('app.current_org'::text, true))`,
        with_check: null,
      });
    }
  });

  it("preserved the RESTRICT foreign key between the two renamed archives", async () => {
    const rows = await prisma.$queryRawUnsafe<{ confdeltype: string; conname: string }[]>(
      // `confdeltype` is Postgres's internal `"char"` (1 byte), which the Prisma
      // driver refuses to deserialize — cast it at the boundary rather than
      // teaching the schema about a catalog type.
      `SELECT con.conname, con.confdeltype::text AS confdeltype
         FROM pg_constraint con
         JOIN pg_class child  ON child.oid  = con.conrelid
         JOIN pg_class parent ON parent.oid = con.confrelid
        WHERE con.contype = 'f'
          AND child.relname  = 'AttentionCommandArchive'
          AND parent.relname = 'NeedsAttentionItemArchive'`
    );
    expect(
      rows.length,
      "the command→item foreign key did not survive the rename. Renaming both " +
        "ends in ONE transaction is the entire reason archive-by-rename beats a " +
        "backfill (a backfill would have to reproduce this relationship and prove it)."
    ).toBeGreaterThan(0);
    // 'r' = RESTRICT. Not cascade, deliberately: an item with decision history
    // is retained (D8 — money-decision history is never dropped).
    expect(rows[0].confdeltype).toBe("r");
  });

  it("carried BOTH legacy partial uniques across, predicate intact", async () => {
    const rows = await prisma.$queryRawUnsafe<{ indexname: string; indexdef: string }[]>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'AgentActionArchive'`
    );
    const byName = new Map(rows.map((r) => [r.indexname, r.indexdef]));

    // The index NAMES are the pre-rename ones on purpose: Postgres renames the
    // relation, not its indexes. Asserting the old names is how a future reader
    // learns that rather than filing a bug about it.
    const verify = byName.get("AgentAction_verify_open_unique");
    expect(verify, "the verify open-card partial unique vanished in the rename").toBeDefined();
    expect(verify).toMatch(/CREATE UNIQUE INDEX/);
    // C-1: a partial unique that silently became FULL would mean one decided card
    // permanently occupies the slot and the next legitimate proposal is swallowed.
    expect(verify).toMatch(/WHERE/);
    expect(verify).toMatch(/'Proposed'/);
    expect(verify).toMatch(/'money-verify'/);

    const dedupe = byName.get("AgentAction_open_dedupe_unique");
    expect(dedupe, "the MCP dedupeKey partial unique vanished in the rename").toBeDefined();
    expect(dedupe).toMatch(/CREATE UNIQUE INDEX/);
    expect(dedupe).toMatch(/WHERE/);
    expect(dedupe).toMatch(/"dedupeKey" IS NOT NULL/);
  });

  it("added BrokerReply.inboxItemId WITHOUT dropping the legacy pointer", async () => {
    const rows = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'BrokerReply'`
    );
    const cols = new Set(rows.map((r) => r.column_name));
    expect(cols.has("inboxItemId"), "the new reply→card pointer is missing").toBe(true);
    // The legacy column still points at rows that now live in
    // `AgentActionArchive`. It is the ONLY link from a reply to its pre-flip
    // decision history, and D8 says that history is never dropped.
    expect(
      cols.has("agentActionId"),
      "the legacy agentActionId pointer was dropped — that is the only link from " +
        "a pre-flip reply to its archived decision"
    ).toBe(true);
  });
});
