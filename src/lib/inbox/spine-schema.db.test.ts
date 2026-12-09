import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import prisma from "../db";
import { withOrg } from "../with-org";
import { ITEM_STATES, SLOT_HOLDING_STATES, TERMINAL_STATES, inboxDedupeKey } from "./contract";
import {
  HAS_DB,
  MIGRATION_SQL_PATH,
  ORG_A,
  ORG_B,
  RUN,
  createItem,
  expectP2002,
  itemFields,
  resolveScopedReader,
  type ScopedReader,
} from "./spine-schema.db.fixture";

/**
 * THE INBOX SPINE'S TWO PARTIAL UNIQUES AND ITS TENANCY, AGAINST REAL POSTGRES.
 *
 * WHY THIS FILE HAD TO EXIST. R2 ships the ONLY dedupe the new spine will ever
 * have: `InboxItem_open_dedupe_unique` and `InboxItem_open_source_unique`. The
 * legacy partial uniques on `AgentAction` (20260711030000, 20260804010000) are
 * the only dedupe that has ever been observed to work in this product, and the
 * new spine deletes the projection layer that would otherwise catch a duplicate
 * downstream. Two brand-new predicates that have never run are exactly the
 * shape of DEFECT_LOG C-20 ("a raw-database primitive ships with ZERO real-
 * database executions"), so every claim below is a MEASUREMENT against a
 * database, not a reading of the schema file.
 *
 * WHAT EACH BLOCK PROVES
 *  1. The pin: TERMINAL_STATES === ['Resolved'] AND the migration's own SQL text
 *     still carries the matching `<> 'Resolved'` predicate on BOTH indexes.
 *     Comments are STRIPPED before matching — a guard that can be satisfied by
 *     its own explaining comment protects nothing.
 *  2. Collision: the colliding pair for EACH index raises P2002.
 *  3. The asymmetry that is the whole product argument: a Resolved row RELEASES
 *     the slot; a Suppressed (snoozed) row HOLDS it. If snoozing released the
 *     slot, the next intake cycle would re-create the identical card and the
 *     snooze would be a no-op — the 68/88 dismissed-card failure, inverted.
 *     Asserted for EVERY non-terminal state, derived from the contract, so a
 *     newly added state cannot quietly opt out.
 *  4. Exposure coherence: the hand-written CHECK that ties `exposureBand` to
 *     whether `exposureCents` is NULL, proven by an insert the database must
 *     REJECT — a materialised sort band that disagrees with the money it
 *     summarises puts an unpriced card at the top of a money-ranked queue.
 *  5. Tenancy: the declared shape (FORCE RLS + tenant_isolation) for all seven
 *     tables, always; and the BEHAVIOUR (org A cannot see org B's InboxItem or
 *     InboxCheckpoint rows in a GUC-scoped transaction) on any connection that
 *     genuinely cannot bypass RLS.
 *
 * ROLE HONESTY, AND WHY THIS FILE TAKES TWO URLS. `FORCE ROW LEVEL SECURITY`
 * only subjects the table owner and a SUPERUSER bypasses RLS unconditionally,
 * so a behavioural isolation probe run as owner/superuser proves NOTHING — it
 * would pass on a table with no policy at all. CI's own `DATABASE_URL` IS the
 * superuser `postgres` (.github/workflows/ci.yml), so a probe gated only on
 * that connection would skip on every run and this file's tenancy claim would
 * be decorative. It therefore follows the repo's rls-behavior*.test.ts
 * convention: when `RLS_APP_DATABASE_URL` is set (CI bootstraps `rls_app` and
 * exports it), the behavioural probe runs on THAT connection, scoped exactly
 * the way `withOrg` scopes — `set_config('app.current_org', …, true)` inside
 * one transaction. Seeding still goes through `DATABASE_URL`.
 *
 * FIXTURE DISCIPLINE: run-scoped ids, nothing is ever deleted, and every
 * assertion is scoped to this run's own orgs — a crashed run can never collide
 * with the next one.
 */

beforeAll(async () => {
  if (!HAS_DB) return;
  for (const org of [ORG_A, ORG_B]) {
    await prisma.organization.create({ data: { id: org, name: `Inbox R2 ${org}` } });
  }
});

describe.skipIf(!HAS_DB)("inbox spine — the terminal-state pin", () => {
  it("TERMINAL_STATES is exactly ['Resolved'] and every other state holds the slot", () => {
    expect([...TERMINAL_STATES]).toEqual(["Resolved"]);
    // Derived, not hand-listed: a new state joins SLOT_HOLDING_STATES the
    // moment it is added to ITEM_STATES, and block 3 below then requires it to
    // actually hold the slot in the DATABASE.
    expect([...SLOT_HOLDING_STATES]).toEqual(
      ITEM_STATES.filter((s) => s !== "Resolved")
    );
  });

  it("the migration's live SQL (comments stripped) carries the matching predicate on BOTH indexes", () => {
    const raw = readFileSync(MIGRATION_SQL_PATH, "utf8");
    // STRIP COMMENTS FIRST. This file's own header explains the `<> 'Resolved'`
    // choice in prose; a guard that its own explanation satisfies is not a
    // guard. Only executable SQL counts.
    const sql = raw
      .replace(/\/\*[\s\S]*?\*\//g, "") // block comments too — a /* */ wrapper
      .split("\n") //                      would otherwise satisfy this guard
      .map((line) => line.replace(/--.*$/, ""))
      .join("\n");
    expect(sql).not.toMatch(/loud failure/i); // comment-stripping actually happened

    const predicate = `"state" <> '${TERMINAL_STATES[0]}'`;
    const dedupeStmt = sql.match(
      /CREATE UNIQUE INDEX "InboxItem_open_dedupe_unique"[\s\S]*?;/
    )?.[0];
    const sourceStmt = sql.match(
      /CREATE UNIQUE INDEX "InboxItem_open_source_unique"[\s\S]*?;/
    )?.[0];

    expect(dedupeStmt, "InboxItem_open_dedupe_unique statement missing").toBeTruthy();
    expect(sourceStmt, "InboxItem_open_source_unique statement missing").toBeTruthy();
    expect(dedupeStmt).toContain(predicate);
    expect(dedupeStmt).toContain(`"dedupeKey" IS NOT NULL`);
    // sourceAgent is an index COLUMN, not a predicate literal — dropping it
    // collapses recon/verify/ar into one key namespace.
    expect(dedupeStmt).toContain(`("orgId", "sourceAgent", "dedupeKey")`);
    expect(sourceStmt).toContain(predicate);
    expect(sourceStmt).toContain(`("orgId", "sourceType", "sourceId")`);

    // And no OTHER terminal state may have crept into either predicate.
    for (const state of SLOT_HOLDING_STATES) {
      expect(dedupeStmt).not.toContain(`'${state}'`);
      expect(sourceStmt).not.toContain(`'${state}'`);
    }
  });

  it("the DEPLOYED predicate matches the file (the database is the authority)", async () => {
    const rows = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND indexname IN
        ('InboxItem_open_dedupe_unique', 'InboxItem_open_source_unique')
      ORDER BY indexname`;
    expect(rows.map((r) => r.indexname)).toEqual([
      "InboxItem_open_dedupe_unique",
      "InboxItem_open_source_unique",
    ]);
    for (const row of rows) {
      expect(row.indexdef, row.indexname).toContain(`(state <> '${TERMINAL_STATES[0]}'`);
    }
  });
});

describe.skipIf(!HAS_DB)("inbox spine — InboxItem_open_dedupe_unique", () => {
  const key = inboxDedupeKey.recon(`${RUN}_ev1`);

  it("a colliding (orgId, sourceAgent, dedupeKey) pair raises P2002", async () => {
    await createItem(ORG_A, itemFields(ORG_A, `${RUN}_d1`, { dedupeKey: key }));
    await expectP2002(
      ORG_A,
      // Different source identity, so ONLY the dedupe index can reject it.
      itemFields(ORG_A, `${RUN}_d2`, { dedupeKey: key, sourceId: `${RUN}_d2_src` }),
      "InboxItem_open_dedupe_unique"
    );
  });

  it("the same key under a DIFFERENT sourceAgent is a different namespace (no collision)", async () => {
    const row = await createItem(
      ORG_A,
      itemFields(ORG_A, `${RUN}_d3`, {
        dedupeKey: key,
        sourceAgent: "verify",
        sourceId: `${RUN}_d3_src`,
      })
    );
    expect(row.id).toBe(`${RUN}_d3`);
  });

  it("the same key in a DIFFERENT org is a different namespace (orgId leads the key)", async () => {
    const row = await createItem(
      ORG_B,
      itemFields(ORG_B, `${RUN}_d4`, { dedupeKey: key, sourceId: `${RUN}_d4_src` })
    );
    expect(row.orgId).toBe(ORG_B);
  });

  it("NULL dedupeKeys never collide (the index is NOT NULLS NOT DISTINCT)", async () => {
    for (const n of ["n1", "n2"]) {
      const row = await createItem(
        ORG_A,
        itemFields(ORG_A, `${RUN}_${n}`, { dedupeKey: null, sourceId: `${RUN}_${n}_src` })
      );
      expect(row.dedupeKey).toBeNull();
    }
  });
});

describe("inbox spine — dedupeKey formulas reject an ambiguous segment", () => {
  it("throws when an interpolated segment contains the ':' separator", () => {
    // A free-text checkType like "amount:gross" would alias two card CLASSES
    // onto one dedupe slot — a silently swallowed card.
    expect(() => inboxDedupeKey.verify("load1", "amount:gross")).toThrow(/must not contain/);
    expect(() => inboxDedupeKey.recon("ev:1")).toThrow(/must not contain/);
    expect(() => inboxDedupeKey.arDunning("fin:1")).toThrow(/must not contain/);
    expect(() => inboxDedupeKey.arReply("msg:1")).toThrow(/must not contain/);
    expect(() => inboxDedupeKey.verify("load1", "")).toThrow(/non-empty/);
    // The legitimate shape still builds.
    expect(inboxDedupeKey.verify("load1", "amount")).toBe("verify:v1:load1:amount");
  });
});

describe.skipIf(!HAS_DB)("inbox spine — exposure band coherence (CHECK)", () => {
  it("rejects priced cents carrying the UNPRICED band (band defaulted, cents set)", async () => {
    let message = "";
    try {
      await createItem(
        ORG_A,
        itemFields(ORG_A, `${RUN}_x1`, {
          sourceId: `${RUN}_x1_src`,
          exposureCents: 123_45, // exposureBand left at its default of 1 = unpriced
          exposureBasis: "invoice",
        })
      );
    } catch (err) {
      message = String((err as Error).message);
    }
    // An unpriced-banded row carrying real money sorts as a real dollar figure
    // at the top of the money-ranked queue. The database must refuse it.
    expect(message).toMatch(/InboxItem_exposure_band_coherent/);
  });

  it("rejects a NULL exposure carrying the PRICED band", async () => {
    let message = "";
    try {
      await createItem(
        ORG_A,
        itemFields(ORG_A, `${RUN}_x2`, {
          sourceId: `${RUN}_x2_src`,
          exposureCents: null,
          exposureBand: 0,
        })
      );
    } catch (err) {
      message = String((err as Error).message);
    }
    expect(message).toMatch(/InboxItem_exposure_band_coherent/);
  });

  it("accepts both coherent shapes (priced with cents, unpriced with NULL)", async () => {
    const priced = await createItem(
      ORG_A,
      itemFields(ORG_A, `${RUN}_x3`, {
        sourceId: `${RUN}_x3_src`,
        exposureCents: 500_00,
        exposureBand: 0,
        exposureBasis: "invoice",
        exposureAt: new Date(),
      })
    );
    expect(priced.exposureCents).toBe(50_000);
    expect(priced.exposureBand).toBe(0);

    const unpriced = await createItem(
      ORG_A,
      itemFields(ORG_A, `${RUN}_x4`, { sourceId: `${RUN}_x4_src` })
    );
    // NULL means "no exposure derivable" — a finding, never 0 (C-5).
    expect(unpriced.exposureCents).toBeNull();
    expect(unpriced.exposureBand).toBe(1);
  });
});

describe.skipIf(!HAS_DB)("inbox spine — InboxItem_open_source_unique", () => {
  it("a colliding (orgId, sourceType, sourceId) pair raises P2002", async () => {
    const sourceId = `${RUN}_shared_src`;
    await createItem(
      ORG_A,
      itemFields(ORG_A, `${RUN}_s1`, { sourceId, dedupeKey: inboxDedupeKey.recon(`${RUN}_s1`) })
    );
    await expectP2002(
      ORG_A,
      // A DIFFERENT dedupeKey, so only the source index can reject it.
      itemFields(ORG_A, `${RUN}_s2`, { sourceId, dedupeKey: inboxDedupeKey.recon(`${RUN}_s2`) }),
      "InboxItem_open_source_unique"
    );
  });

  it("the same (sourceType, sourceId) in another org is allowed", async () => {
    const sourceId = `${RUN}_shared_src`;
    const row = await createItem(
      ORG_B,
      itemFields(ORG_B, `${RUN}_s3`, { sourceId, dedupeKey: inboxDedupeKey.recon(`${RUN}_s3`) })
    );
    expect(row.orgId).toBe(ORG_B);
  });
});

describe.skipIf(!HAS_DB)("inbox spine — only Resolved releases the slot", () => {
  it("a RESOLVED row releases both slots (the same card may legitimately return)", async () => {
    const key = inboxDedupeKey.verify(`${RUN}_load_r`, "amount");
    const sourceId = `${RUN}_r_src`;
    const first = await createItem(
      ORG_A,
      itemFields(ORG_A, `${RUN}_r1`, { dedupeKey: key, sourceId, sourceAgent: "verify" })
    );
    await withOrg(ORG_A, (tx) =>
      tx.inboxItem.update({
        where: { id: first.id },
        data: { state: "Resolved", resolvedAt: new Date() },
      })
    );
    // Same dedupeKey AND same (sourceType, sourceId): both partial indexes must
    // have released, or this insert fails.
    const second = await createItem(
      ORG_A,
      itemFields(ORG_A, `${RUN}_r2`, { dedupeKey: key, sourceId, sourceAgent: "verify" })
    );
    expect(second.state).toBe("Open");
  });

  it.each(SLOT_HOLDING_STATES)(
    "a %s row HOLDS both slots (a snooze must not be a no-op)",
    async (state) => {
      const key = inboxDedupeKey.verify(`${RUN}_load_${state}`, "amount");
      const sourceId = `${RUN}_${state}_src`;
      const first = await createItem(
        ORG_A,
        itemFields(ORG_A, `${RUN}_h_${state}`, { dedupeKey: key, sourceId, sourceAgent: "verify" })
      );
      await withOrg(ORG_A, (tx) =>
        tx.inboxItem.update({
          where: { id: first.id },
          data: {
            state,
            ...(state === "Suppressed"
              ? {
                  suppressedUntil: new Date(Date.now() + 86_400_000),
                  suppressReason: "snoozed_by_owner",
                }
              : {}),
          },
        })
      );
      // Held by the dedupe index (distinct source identity isolates it)...
      await expectP2002(
        ORG_A,
        itemFields(ORG_A, `${RUN}_h2_${state}`, {
          dedupeKey: key,
          sourceId: `${sourceId}_other`,
          sourceAgent: "verify",
        }),
        `InboxItem_open_dedupe_unique with state=${state}`
      );
      // ...and independently by the source index (distinct dedupeKey).
      await expectP2002(
        ORG_A,
        itemFields(ORG_A, `${RUN}_h3_${state}`, {
          dedupeKey: `${key}:other`,
          sourceId,
          sourceAgent: "verify",
        }),
        `InboxItem_open_source_unique with state=${state}`
      );
    }
  );
});

describe.skipIf(!HAS_DB)("inbox spine — tenancy", () => {
  const TABLES = [
    "InboxItem",
    "InboxCommand",
    "InboxCheckpoint",
    "InboxCheckpointWrite",
    "InboxSignal",
    "InboxBaseline",
    "GraphSchedule",
  ];
  let reader: ScopedReader | null = null;
  let skipReason = "";

  beforeAll(async () => {
    reader = await resolveScopedReader();
    if (!reader) {
      skipReason =
        `no NOBYPASSRLS connection available (DATABASE_URL role bypasses RLS and ` +
        `RLS_APP_DATABASE_URL is unset), so a behavioural probe would pass on a ` +
        `table with NO policy at all. CI sets RLS_APP_DATABASE_URL after ` +
        `bootstrapping rls_app (.github/workflows/ci.yml).`;
    }
  });

  afterAll(async () => {
    await reader?.close();
  });

  it("all seven new tables are FORCE RLS with a tenant_isolation policy (declared shape)", async () => {
    const rows = await prisma.$queryRaw<
      { relname: string; forced: boolean; policies: bigint }[]
    >`
      SELECT c.relname,
             c.relforcerowsecurity AS forced,
             (SELECT count(*) FROM pg_policies p
               WHERE p.schemaname = 'public' AND p.tablename = c.relname
                 AND p.policyname = 'tenant_isolation') AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname`;
    const mine = rows.filter((r) => TABLES.includes(r.relname));
    expect(mine.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
    for (const row of mine) {
      expect(row.forced, `${row.relname} FORCE RLS`).toBe(true);
      expect(Number(row.policies), `${row.relname} tenant_isolation`).toBe(1);
    }
  });

  it("org A cannot read org B's InboxItem or InboxCheckpoint rows under a GUC-scoped tx", async (ctx) => {
    if (!reader) {
      // Loud, not silent — and NOT the normal case: CI provides
      // RLS_APP_DATABASE_URL, so this branch means the probe was genuinely
      // unavailable rather than quietly disabled.
      console.warn(`[inbox spine] SKIPPING behavioural isolation: ${skipReason}`);
      ctx.skip();
      return;
    }

    const itemB = await createItem(
      ORG_B,
      itemFields(ORG_B, `${RUN}_iso_item_b`, { sourceId: `${RUN}_iso_b_src` })
    );
    const checkpointB = await withOrg(ORG_B, (tx) =>
      tx.inboxCheckpoint.create({
        data: {
          id: `${RUN}_iso_cp_b`,
          orgId: ORG_B,
          threadId: `v1:${ORG_B}:item:${itemB.id}`,
          checkpointId: `${RUN}_cp1`,
          graphKey: "itemGraph",
          graphVersion: "0.0.0-inert",
          serdeType: "json",
          checkpointBytes: Buffer.from("{}"),
          metadataBytes: Buffer.from("{}"),
        },
      })
    );

    // Deliberately UNFILTERED reads inside org A's GUC: an app-layer
    // `where: { orgId }` would prove the filter, not the policy.
    const seenItems = await reader.itemOrgIds(ORG_A);
    expect(seenItems.length, `${reader.label}: positive control — A sees its own`).toBeGreaterThan(0);
    expect([...new Set(seenItems)]).toEqual([ORG_A]);

    expect(await reader.checkpointOrgId(ORG_A, checkpointB.id)).toBeNull();
    expect(await reader.itemOrgId(ORG_A, itemB.id)).toBeNull();

    // And org B still sees both of its own rows — "isolated" must be
    // distinguishable from "broken" (a USING(false) policy passes every
    // denial assertion above).
    expect(await reader.itemOrgId(ORG_B, itemB.id)).toBe(ORG_B);
    expect(await reader.checkpointOrgId(ORG_B, checkpointB.id)).toBe(ORG_B);
  });
});
