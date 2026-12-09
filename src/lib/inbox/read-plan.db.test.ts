import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import prisma from "../db";
import { listInboxItems } from "./read";
import { inboxPriorityRank } from "./priority-rank";
import {
  HAS_DB,
  captureSql,
  createOrg,
  dropOrg,
  ensureCursorSecret,
  findPageStatement,
  seedItems,
  type CapturedStatement,
} from "./pricing.db.fixture";

/**
 * THE PLANNER GATE — "`EXPLAIN` shows the composite index" (revised plan, R4).
 *
 * WHY A SEPARATE FILE FROM `read.db.test.ts`. That file proves the read returns
 * the RIGHT ROWS; this one proves it gets them the RIGHT WAY. Both matter and
 * they fail for different reasons: a correct query that sorts the tenant's whole
 * open set in memory passes every correctness assertion and falls over on the
 * first tenant with real volume.
 *
 * THE SQL EXPLAINED HERE IS CAPTURED FROM THE DRIVER *DURING THIS TEST RUN* —
 * statement text AND bound values — by `captureSql`. It is never hand-written
 * from the `orderBy`, and it is no longer a constant pasted out of a Postgres
 * log either. That earlier shape was a guard that could hollow itself out: the
 * pasted statement was the thing being EXPLAINed, so any change to the read
 * path's `where`/`orderBy` would leave this file happily measuring SQL the
 * application had stopped sending. (It nearly happened — the C-1 keyset fix
 * changed the WHERE from a spread to an `AND`.) `PAGE_ONE_SQL` below is kept,
 * but demoted to a DRIFT ALARM: the first assertion is that the live capture
 * still equals it, so a change to the query fails this suite loudly instead of
 * quietly making it meaningless.
 *
 * BOTH PAGES ARE EXPLAINED. Page 1 has no keyset predicate; page 2 carries the
 * five-branch `OR` chain ANDed with the filters, which is a materially different
 * statement and the one a real reader hits on every scroll.
 *
 * PLANS ARE TAKEN THROUGH THE `rls_app` ROLE when one is available, because the
 * plan a superuser gets is not the plan production gets: RLS is bypassed for
 * superusers, so the policy's own qual never enters the plan. Without that role
 * the test still runs (and says so) rather than skipping the planner claim.
 */

const RUN = `inboxr4pl_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}o`;
const ROWS = 1000;

/** The R4 index (migration 20260819010000) — the one the four-state `open` view
 *  can actually scan in order. */
const SORT_INDEX = "InboxItem_orgId_priorityRank_exposureBand_exposureCents_pri_idx";
/** R2's index. Still correct, still used — but only for a SINGLE state. */
const R2_INDEX = "InboxItem_orgId_state_priorityRank_exposureBand_exposureCen_idx";

/**
 * THE DRIFT ALARM. Not the subject of the EXPLAINs — the live capture is. If
 * this assertion fails, the read path's query changed: re-measure the plans,
 * then update this constant deliberately.
 */
const PAGE_ONE_SQL = `SELECT "t0"."id", "t0"."kind", "t0"."reasonCode", "t0"."sourceAgent", "t0"."sourceType", "t0"."entityType", "t0"."entityId", "t0"."state", "t0"."executionState", "t0"."version", "t0"."sourceFingerprint", "t0"."proposalHash", "t0"."proposedActionKey", "t0"."proposedArgs", "t0"."proposedBy", "t0"."reopenedCount", "t0"."businessDueAt", "t0"."slaDueAt", "t0"."priorityTier", "t0"."priorityRank", "t0"."priorityAt", "t0"."firstSeenAt", "t0"."exposureCents", "t0"."exposureBand", "t0"."exposureBasis", "t0"."exposureAt", "t0"."customerId", "t0"."loadId", "t0"."financialsId", "t0"."evidenceId", "t0"."blockedReason", "t0"."createdAt" FROM "public"."InboxItem" AS "t0" WHERE ("t0"."orgId" = $1 AND "t0"."state" IN ($2,$3,$4,$5) AND "t0"."createdAt" <= $6) ORDER BY "t0"."priorityRank" ASC, "t0"."exposureBand" ASC, "t0"."exposureCents" DESC, "t0"."priorityAt" ASC, "t0"."id" ASC LIMIT $7`;

let pageOne: CapturedStatement;
let pageTwo: CapturedStatement;
let planOne: unknown;
let planTwo: unknown;
let singleStatePlan: unknown;
let planRole = "unknown";

beforeAll(async () => {
  if (!HAS_DB) return;
  ensureCursorSecret();
  await createOrg(ORG, `Inbox R4 plan ${ORG}`);

  const specs: { id: string; over?: Record<string, unknown> }[] = [];
  for (let i = 0; i < ROWS; i++) {
    const unpriced = i % 4 === 0;
    specs.push({
      id: `${RUN}_${String(i).padStart(5, "0")}`,
      over: {
        sourceAgent: ["recon", "ar", "verify", "watch"][i % 4],
        kind: `kind_${i % 7}`,
        priorityTier: "Today",
        priorityRank: inboxPriorityRank("Today", i % 50),
        priorityAt: new Date(Date.UTC(2026, 7, 1, 0, i % 600)),
        exposureCents: unpriced ? null : (i * 977) % 5_000_00,
        exposureBand: unpriced ? 1 : 0,
        exposureBasis: unpriced ? "none" : "invoice",
      },
    });
  }
  // Chunked: a 1000-row createMany is one statement, but the parameter count is
  // 1000 x the column count and node-pg has a 65535 bind-parameter ceiling.
  for (let i = 0; i < specs.length; i += 100) {
    await seedItems(ORG, specs.slice(i, i + 100));
  }

  // The planner reasons from statistics. Without this the table looks empty and
  // a sequential scan wins for reasons that have nothing to do with the index.
  await prisma.$executeRawUnsafe(`ANALYZE "InboxItem"`);

  // ONE traversal, two captured statements: the unpaged read and the keyset
  // continuation from its own cursor.
  const first = await captureSql(() => listInboxItems({ orgId: ORG, now: new Date(), limit: 25 }));
  pageOne = findPageStatement(first.statements);
  const cursor = first.result.nextCursor;
  if (cursor === null) throw new Error("plan fixture: page 1 produced no cursor to explain");
  const second = await captureSql(() =>
    listInboxItems({ orgId: ORG, now: new Date(), limit: 25, cursor })
  );
  pageTwo = findPageStatement(second.statements);

  planOne = await explain(pageOne);
  planTwo = await explain(pageTwo);
  singleStatePlan = await explain(singleStateVariant(pageOne));
}, 300_000);

/**
 * Page 1's statement with the four-value `state IN (…)` collapsed to a single
 * equality, and the trailing placeholders RENUMBERED to match. Derived from the
 * captured statement rather than written out, so it stays the same query in
 * every other respect — the state predicate is the only variable under study.
 */
function singleStateVariant(page: CapturedStatement): CapturedStatement {
  const text = page.text
    .replace(`"t0"."state" IN ($2,$3,$4,$5)`, `"t0"."state" = $2`)
    .replace("$6", "$3")
    .replace("$7", "$4");
  // orgId, one state, and the original asOf + limit bindings.
  return { text, values: [page.values[0], page.values[1], page.values[5], page.values[6]] };
}

afterAll(async () => {
  if (!HAS_DB) return;
  await dropOrg(ORG);
});

/** EXPLAIN one captured statement with its OWN bound values. */
async function explain(statement: CapturedStatement): Promise<unknown> {
  const sql = `EXPLAIN (FORMAT JSON, COSTS false) ${statement.text}`;
  const appUrl = process.env.RLS_APP_DATABASE_URL;
  if (appUrl !== undefined && appUrl.length > 0) {
    const client = new pg.Client({ connectionString: appUrl });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.current_org', $1, true)`, [ORG]);
      const result = await client.query(sql, statement.values);
      await client.query("COMMIT");
      planRole = "rls_app (production-parity: the RLS policy qual is in the plan)";
      return result.rows[0]["QUERY PLAN"];
    } finally {
      await client.end();
    }
  }
  planRole = "DATABASE_URL role (RLS bypassed — the policy qual is NOT in this plan)";
  const rows = await prisma.$queryRawUnsafe<{ "QUERY PLAN": unknown }[]>(sql, ...statement.values);
  return rows[0]["QUERY PLAN"];
}

/** Every planner claim this file makes, applied to one plan. */
function expectOrderedIndexScan(plan: unknown, label: string): void {
  const text = JSON.stringify(plan);
  console.log(`[read-plan] ${label} (explained as ${planRole})\n${JSON.stringify(plan, null, 2)}`);
  expect(text, `${label}: expected the R4 rank index`).toContain(SORT_INDEX);
  expect(text, `${label}: expected no heap scan`).not.toContain("Seq Scan");
  // The point of the index (and of materialising `exposureBand` at all) is that
  // `ORDER BY … LIMIT` is answered by walking it. A `Sort` node would mean the
  // tenant's whole open set is sorted in memory on every page, so latency grows
  // with the tenant instead of with the page.
  expect(text, `${label}: expected no sort`).not.toContain('"Sort"');
  expect(text, `${label}: expected no incremental sort`).not.toContain("Incremental Sort");
}

describe.skipIf(!HAS_DB)("listInboxItems — the planner uses the composite sort index", () => {
  it("still emits the statement this file's constant pins (drift alarm)", () => {
    // If THIS fails, nothing below is measuring the application any more.
    expect(pageOne.text).toBe(PAGE_ONE_SQL);
  });

  it("page 1 — ordered index scan, no sort, no heap scan", () => {
    expectOrderedIndexScan(planOne, "page 1");
  });

  it("page 2 — the keyset continuation is ALSO an ordered index scan", () => {
    // The statement a real reader hits on every scroll: the five-branch keyset
    // `OR` chain ANDed with the filters. It is a materially different query from
    // page 1, and explaining only page 1 would leave the expensive one unmeasured.
    expect(pageTwo.text).not.toBe(pageOne.text);
    expect(pageTwo.text).toContain("ORDER BY");
    expectOrderedIndexScan(planTwo, "page 2");
  });

  it("answers the single-state query without a sort too", () => {
    expect(JSON.stringify(singleStatePlan)).not.toContain('"Sort"');
  });

  /**
   * THE MEASUREMENT THAT JUSTIFIES THE R4 MIGRATION — pinned, so it can never
   * decay into an unfalsifiable comment.
   *
   * The R4 index is dropped INSIDE A TRANSACTION THAT IS THEN ROLLED BACK, so
   * the database is left exactly as it was, and the plan Postgres produces
   * without it is measured rather than remembered. If a future reader deletes
   * migration 20260819010000 believing R2's index was already enough, this test
   * is the thing that tells them what actually happens: a Sort over the tenant's
   * whole open set.
   */
  it("without the R4 index the four-state query falls back to a SORT (this is why it exists)", async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    let text: string;
    try {
      await client.query("BEGIN");
      await client.query(`DROP INDEX "${SORT_INDEX}"`);
      const result = await client.query(
        `EXPLAIN (FORMAT JSON, COSTS false) ${pageOne.text}`,
        pageOne.values
      );
      text = JSON.stringify(result.rows[0]["QUERY PLAN"]);
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
    console.log(`[read-plan] plan WITHOUT the R4 index\n${text}`);
    expect(text).toContain('"Sort"');
    // ...and the R2 index, whose name is right there in the sort's input, is not
    // what rescues it — that is the whole point.
    expect(text).not.toContain(`"Index Name":"${R2_INDEX}"`);
  });
});
