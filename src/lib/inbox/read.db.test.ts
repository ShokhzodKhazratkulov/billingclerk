import { describe, it, expect, beforeAll, afterAll } from "vitest";
import prisma from "../db";
import { listInboxItems } from "./read";
import { inboxPriorityRank } from "./priority-rank";
import { HAS_DB, createOrg, dropOrg, ensureCursorSecret, seedItems } from "./pricing.db.fixture";

/**
 * THE MONEY-RANKED READ MODEL, AGAINST A REAL DATABASE.
 *
 * WHY THIS FILE HAD TO EXIST (DEFECT_LOG C-20). Four of this surface's claims
 * are claims about SQL, and none of them can be checked by reading TypeScript:
 *
 *  1. "Pipeline outranks every dollar figure" — provable only by putting an
 *     UNPRICED Pipeline card in the same table as a $1,000,000 priced card and
 *     seeing which one comes back first.
 *  2. "`exposureBand` stops `ORDER BY … DESC` putting NULLs first" (C-1) —
 *     Postgres's NULLS FIRST default is the whole reason the band column exists,
 *     and only Postgres can be asked whether it worked.
 *  3. Keyset traversal is COMPLETE — every row exactly once, no gap, no repeat.
 *     A five-key OR chain that disagrees with the ORDER BY by one branch loses
 *     rows silently; the only honest test is to walk the whole set page by page
 *     and compare it to the single-shot read.
 *  4. The envelope's totals are computed under the PAGE's filters (C-1), and
 *     `asOf` really does bound the aggregates as well as the page.
 */

const RUN = `inboxr4rd_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}o`;

/** A fixed base instant so `priorityAt` ordering is deterministic. */
const BASE = new Date("2026-08-01T00:00:00.000Z");

const AGENTS = ["recon", "ar", "verify"] as const;
const PRICED_PER_AGENT = 12;
const UNPRICED_AGENT = "watch";
const UNPRICED_COUNT = 15;
const RESOLVED_COUNT = 9;

/**
 * The multi-page SEARCH fixture. `needle` rows match `q`, `hay` rows do not, and
 * their exposures INTERLEAVE so that a traversal which silently dropped the
 * search on page 2 would immediately return hay. Sized so `q` spans three pages
 * at limit 3 — a one-page search can never catch that bug.
 */
const SEARCH_TERM = "needlefindme";
const SEARCH_AGENT = "chat";
const NEEDLES = 8;
const HAY = 8;
/** Interleaved: needle 80000, hay 79900, needle 79800, hay 79700, … */
const needleCents = (i: number) => 800_00 - i * 2 * 100;
const hayCents = (i: number) => 800_00 - (i * 2 + 1) * 100;

/** One row per non-`Open` OPEN-view state, so dropping one from the view's list
 *  is a failing test rather than an invisible narrowing. */
const OPEN_STATE_SAMPLE = ["Processing", "Escalated", "Blocked"] as const;
const SUPPRESSED_COUNT = 2;

beforeAll(async () => {
  if (!HAS_DB) return;
  ensureCursorSecret();
  await createOrg(ORG, `Inbox R4 read ${ORG}`);

  const specs: { id: string; over?: Record<string, unknown> }[] = [];

  // THE HEADLINE ROW: tier `Pipeline`, and deliberately UNPRICED. If the sort
  // were money-first it would land at the very bottom; the contract says it
  // belongs at the very top, because a broken pipeline makes every dollar below
  // it a lie.
  specs.push({
    id: `${RUN}_a_pipeline`,
    over: {
      sourceAgent: "watch",
      kind: "pipeline_drought",
      reasonCode: "intake_silent",
      priorityTier: "Pipeline",
      priorityRank: inboxPriorityRank("Pipeline"),
      priorityAt: BASE,
      exposureCents: null,
      exposureBand: 1,
      exposureBasis: "none",
    },
  });

  // ...and the loudest possible dollar figure, one tier below it.
  specs.push({
    id: `${RUN}_b_million`,
    over: {
      sourceAgent: "ar",
      kind: "ar_dunning_draft",
      reasonCode: "invoice_overdue",
      priorityTier: "Now",
      priorityRank: inboxPriorityRank("Now"),
      priorityAt: BASE,
      exposureCents: 100_000_000,
      exposureBand: 0,
      exposureBasis: "invoice",
    },
  });

  AGENTS.forEach((agent, agentIndex) => {
    for (let i = 0; i < PRICED_PER_AGENT; i++) {
      specs.push({
        id: `${RUN}_p_${agent}_${String(i).padStart(3, "0")}`,
        over: {
          sourceAgent: agent,
          kind: `${agent}_card`,
          reasonCode: `${agent}_reason_${i}`,
          priorityTier: "Today",
          priorityRank: inboxPriorityRank("Today", i % 3),
          priorityAt: new Date(BASE.getTime() + i * 60_000),
          exposureCents: 1_000 + agentIndex * 100_000 + i * 37,
          exposureBand: 0,
          exposureBasis: agent === "recon" ? "evidence" : "invoice",
        },
      });
    }
  });

  for (let i = 0; i < UNPRICED_COUNT; i++) {
    specs.push({
      id: `${RUN}_u_${String(i).padStart(3, "0")}`,
      over: {
        sourceAgent: UNPRICED_AGENT,
        kind: "watch_unknown",
        reasonCode: `unpriceable_${i}`,
        priorityTier: "Today",
        priorityRank: inboxPriorityRank("Today"),
        priorityAt: new Date(BASE.getTime() + i * 60_000),
        exposureCents: null,
        exposureBand: 1,
        exposureBasis: "none",
      },
    });
  }

  // The multi-page search fixture.
  for (let i = 0; i < NEEDLES; i++) {
    specs.push({
      id: `${RUN}_n_${String(i).padStart(3, "0")}`,
      over: {
        sourceAgent: SEARCH_AGENT,
        kind: "chat_card",
        reasonCode: `${SEARCH_TERM}_${i}`,
        priorityTier: "Review",
        priorityRank: inboxPriorityRank("Review"),
        priorityAt: BASE,
        exposureCents: needleCents(i),
        exposureBand: 0,
        exposureBasis: "invoice",
      },
    });
  }
  for (let i = 0; i < HAY; i++) {
    specs.push({
      id: `${RUN}_h_${String(i).padStart(3, "0")}`,
      over: {
        sourceAgent: SEARCH_AGENT,
        kind: "chat_card",
        reasonCode: `haystack_${i}`,
        priorityTier: "Review",
        priorityRank: inboxPriorityRank("Review"),
        priorityAt: BASE,
        exposureCents: hayCents(i),
        exposureBand: 0,
        exposureBasis: "invoice",
      },
    });
  }

  // One row per remaining OPEN-view state, and the snoozed rows that belong to
  // `activity` alongside the resolved ones.
  OPEN_STATE_SAMPLE.forEach((state, i) => {
    specs.push({
      id: `${RUN}_s_${state}`,
      over: {
        sourceAgent: SEARCH_AGENT,
        kind: "state_sample",
        reasonCode: `state_${state}`,
        state,
        priorityTier: "Later",
        priorityRank: inboxPriorityRank("Later", i),
        priorityAt: BASE,
        exposureCents: null,
        exposureBand: 1,
        exposureBasis: "none",
      },
    });
  });
  for (let i = 0; i < SUPPRESSED_COUNT; i++) {
    specs.push({
      id: `${RUN}_z_supp_${i}`,
      over: {
        sourceAgent: SEARCH_AGENT,
        kind: "state_sample",
        reasonCode: `snoozed_${i}`,
        state: "Suppressed",
        suppressedUntil: new Date("2026-09-01T00:00:00.000Z"),
        suppressReason: "waiting on the broker",
        priorityTier: "Later",
        priorityRank: inboxPriorityRank("Later"),
        priorityAt: BASE,
        exposureCents: null,
        exposureBand: 1,
        exposureBasis: "none",
      },
    });
  }

  // Settled work — must be absent from `open` and present in `activity`.
  for (let i = 0; i < RESOLVED_COUNT; i++) {
    specs.push({
      id: `${RUN}_r_${String(i).padStart(3, "0")}`,
      over: {
        sourceAgent: "recon",
        kind: "recon_card",
        reasonCode: `settled_${i}`,
        state: "Resolved",
        priorityTier: "Later",
        priorityRank: inboxPriorityRank("Later"),
        priorityAt: BASE,
        exposureCents: 5_00,
        exposureBand: 0,
        exposureBasis: "invoice",
      },
    });
  }

  await seedItems(ORG, specs);
}, 120_000);

afterAll(async () => {
  if (!HAS_DB) return;
  await dropOrg(ORG);
});

const OPEN_TOTAL =
  2 +
  AGENTS.length * PRICED_PER_AGENT +
  UNPRICED_COUNT +
  NEEDLES +
  HAY +
  OPEN_STATE_SAMPLE.length;
const ACTIVITY_TOTAL = RESOLVED_COUNT + SUPPRESSED_COUNT;

function now(): Date {
  return new Date();
}

describe.skipIf(!HAS_DB)("listInboxItems — the order", () => {
  it("puts an UNPRICED Pipeline card above a $1,000,000 priced card", async () => {
    const page = await listInboxItems({ orgId: ORG, now: now(), limit: 5 });
    expect(page.items[0].id).toBe(`${RUN}_a_pipeline`);
    expect(page.items[0].exposureCents).toBeNull();
    expect(page.items[1].id).toBe(`${RUN}_b_million`);
  });

  it("sorts every priced row above every unpriced one, and money DESC inside the band", async () => {
    const page = await listInboxItems({ orgId: ORG, now: now(), limit: 100 });
    expect(page.items).toHaveLength(OPEN_TOTAL);

    // Non-decreasing under the five-key order, checked pairwise. This is the
    // C-1 assertion: with `exposureCents DESC` alone Postgres would surface the
    // NULLs FIRST — inside each rank the band must sort them last instead.
    for (let i = 1; i < page.items.length; i++) {
      const prev = page.items[i - 1];
      const curr = page.items[i];
      expect(compareSortKey(prev, curr)).toBeLessThanOrEqual(0);
    }

    const rank = inboxPriorityRank("Today");
    const inRank = page.items.filter((item) => item.priorityRank === rank);
    const firstUnpriced = inRank.findIndex((item) => item.exposureBand === 1);
    expect(firstUnpriced).toBeGreaterThan(0);
    expect(inRank.slice(firstUnpriced).every((item) => item.exposureCents === null)).toBe(true);
  });

  /**
   * THE VIEW MEMBERSHIP TEST, written so DROPPING a state is a failure.
   *
   * The earlier version of this test asserted only "no Resolved in `open`" and
   * "activity holds the Resolved rows" — which passes unchanged if `Suppressed`
   * is quietly removed from `ACTIVITY_STATES`, or if `Blocked` falls out of
   * `OPEN_STATES`. Both narrowings hide work while every count still looks
   * self-consistent, which is the 88-card failure's exact signature. So the
   * fixture now contains a row in EVERY state and both views are asserted to be
   * a PARTITION: each state appears in exactly one of them, and nothing is in
   * neither.
   */
  it("`open` holds every non-terminal, non-snoozed state — and nothing else", async () => {
    const open = await listInboxItems({ orgId: ORG, now: now(), limit: 100 });
    const states = new Set(open.items.map((item) => item.state));
    expect([...states].sort()).toEqual(["Blocked", "Escalated", "Open", "Processing"]);
    expect(open.totalCount).toBe(OPEN_TOTAL);
    // Neither a snoozed nor a settled card may leak into the work list.
    expect(open.items.some((item) => item.state === "Suppressed")).toBe(false);
    expect(open.items.some((item) => item.state === "Resolved")).toBe(false);
  });

  it("`activity` holds BOTH the settled and the snoozed work — a snooze is never a delete", async () => {
    const activity = await listInboxItems({
      orgId: ORG,
      now: now(),
      limit: 100,
      filters: { view: "activity" },
    });
    expect(activity.totalCount).toBe(ACTIVITY_TOTAL);
    const byState = new Map<string, number>();
    for (const item of activity.items) {
      byState.set(item.state, (byState.get(item.state) ?? 0) + 1);
    }
    expect(byState.get("Resolved")).toBe(RESOLVED_COUNT);
    // If `Suppressed` were dropped from ACTIVITY_STATES, a dismissed card would
    // be reachable from NO view at all — invisible, but still holding its dedupe
    // slot, so intake could never re-raise it either.
    expect(byState.get("Suppressed")).toBe(SUPPRESSED_COUNT);
    expect([...byState.keys()].sort()).toEqual(["Resolved", "Suppressed"]);
  });

  it("the two views PARTITION the tenant: every seeded row is in exactly one", async () => {
    const open = await listInboxItems({ orgId: ORG, now: now(), limit: 100 });
    const activity = await listInboxItems({
      orgId: ORG,
      now: now(),
      limit: 100,
      filters: { view: "activity" },
    });
    const total = await prisma.inboxItem.count({ where: { orgId: ORG } });
    expect(open.totalCount + activity.totalCount).toBe(total);
    const ids = new Set([...open.items, ...activity.items].map((item) => item.id));
    expect(ids.size).toBe(total);
  });
});

describe.skipIf(!HAS_DB)("listInboxItems — keyset traversal", () => {
  it("walks the whole set exactly once, in the same order as one big read", async () => {
    const single = await listInboxItems({ orgId: ORG, now: now(), limit: 100 });
    const walked: string[] = [];
    let cursor: string | null = null;
    let pages = 0;

    do {
      const page = await listInboxItems({ orgId: ORG, now: now(), limit: 7, cursor });
      walked.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
      expect(pages).toBeLessThan(50); // a runaway traversal is a failure, not a hang
    } while (cursor !== null);

    expect(walked).toEqual(single.items.map((item) => item.id));
    expect(new Set(walked).size).toBe(walked.length);
  });

  /**
   * THE REGRESSION TEST FOR A MEASURED, SHIPPED BUG (2026-08-18, panel finding).
   *
   * `read.ts` used to build the page's predicate as
   *   `{ ...whereForFilters(...), ...afterCursor(cursor) }`
   * and BOTH of those objects carry an `OR` key — the free-text search's, and
   * the keyset's. Object spread does not merge same-named keys, it REPLACES
   * them: the keyset's `OR` silently overwrote the search's, so page 1 was
   * filtered and page 2 onward was NOT, while `totalCount`, exposure groups
   * and every band count still described the correctly-filtered set. The user
   * sees a search that "works", then quietly starts returning everything, with a
   * header that insists it did not.
   *
   * It was invisible to the old suite because the only search test used a single
   * page — a one-page search can never exercise a cursor at all. So this walks a
   * term across THREE pages, over a fixture whose non-matching rows are
   * INTERLEAVED with the matching ones by exposure, meaning an unfiltered page 2
   * returns hay on its very first row.
   *
   * The fix composes the two predicates with `AND` instead of spreading them.
   */
  it("keeps the free-text filter on EVERY page, not just the first", async () => {
    const filters = { q: SEARCH_TERM };
    const first = await listInboxItems({ orgId: ORG, now: now(), limit: 3, filters });
    expect(first.totalCount).toBe(NEEDLES);
    expect(first.nextCursor).not.toBeNull();

    const walked: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await listInboxItems({ orgId: ORG, now: now(), limit: 3, cursor, filters });
      // THE ASSERTION THE BUG FAILED: every row on every page still matches.
      for (const item of page.items) {
        expect(item.reasonCode).toContain(SEARCH_TERM);
      }
      walked.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
      expect(pages).toBeLessThan(20);
    } while (cursor !== null);

    expect(pages).toBeGreaterThan(1); // a one-page walk would prove nothing
    expect(walked).toHaveLength(NEEDLES);
    expect(new Set(walked).size).toBe(NEEDLES);
    // The envelope's total and the rows the traversal actually yields agree —
    // which is the property the bug broke while leaving both halves plausible.
    expect(walked.length).toBe(first.totalCount);
  });

  it("keeps an agent chip applied on later pages too", async () => {
    // The same spread-collision class, reached through a different filter: an
    // equality filter cannot be clobbered by the keyset `OR`, so this is the
    // control that says the walk itself is sound.
    const filters = { sourceAgent: SEARCH_AGENT };
    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listInboxItems({ orgId: ORG, now: now(), limit: 4, cursor, filters });
      for (const item of page.items) expect(item.sourceAgent).toBe(SEARCH_AGENT);
      walked.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(walked).toHaveLength(NEEDLES + HAY + OPEN_STATE_SAMPLE.length);
  });

  it("refuses a cursor replayed under different filters", async () => {
    const page = await listInboxItems({ orgId: ORG, now: now(), limit: 3 });
    expect(page.nextCursor).not.toBeNull();
    await expect(
      listInboxItems({
        orgId: ORG,
        now: now(),
        limit: 3,
        cursor: page.nextCursor,
        filters: { sourceAgent: "recon" },
      })
    ).rejects.toThrow(/cursor rejected \(filter-mismatch\)/);
  });

  it("holds `asOf`: a row inserted mid-traversal changes neither a later page nor its totals", async () => {
    const first = await listInboxItems({ orgId: ORG, now: now(), limit: 5 });
    expect(first.nextCursor).not.toBeNull();

    const intruderId = `${RUN}_z_intruder`;
    await seedItems(ORG, [
      {
        id: intruderId,
        over: {
          sourceAgent: "ar",
          priorityTier: "Pipeline",
          priorityRank: inboxPriorityRank("Pipeline"),
          priorityAt: BASE,
          exposureCents: 999_999_00,
          exposureBand: 0,
          exposureBasis: "invoice",
        },
      },
    ]);
    try {
      const second = await listInboxItems({
        orgId: ORG,
        now: now(),
        limit: 5,
        cursor: first.nextCursor,
      });
      expect(second.items.some((item) => item.id === intruderId)).toBe(false);
      expect(second.totalCount).toBe(first.totalCount);
      expect(second.asOf).toBe(first.asOf);
    } finally {
      await prisma.inboxItem.deleteMany({ where: { id: intruderId } });
    }
  });
});

describe.skipIf(!HAS_DB)("listInboxItems — the truthful envelope", () => {
  it("computes totalCount, same-basis exposure groups and bands under the PAGE's filters", async () => {
    const page = await listInboxItems({
      orgId: ORG,
      now: now(),
      limit: 5,
      filters: { sourceAgent: "recon" },
    });
    expect(page.items).toHaveLength(5); // the page is SHORTER than the total…
    expect(page.totalCount).toBe(PRICED_PER_AGENT); // …and the total is not the page

    // Crossfooted against an independent SQL sum over the same predicate, so the
    // envelope's dollars are measured rather than asserted (§4's crossfoot rule
    // applied to the read path).
    const [independent] = await prisma.$queryRaw<{ sum: bigint | null; n: bigint }[]>`
      SELECT sum("exposureCents")::bigint AS sum, count(*) AS n
        FROM "InboxItem"
       WHERE "orgId" = ${ORG}
         AND "sourceAgent" = 'recon'
         AND "state" IN ('Open','Processing','Escalated','Blocked')`;
    expect(page.totalCount).toBe(Number(independent.n));
    expect(page.exposureGroups).toEqual([
      { basis: "evidence", count: PRICED_PER_AGENT, exposureCents: Number(independent.sum) },
    ]);
    expect(page.bands).toEqual([
      { band: 0, count: PRICED_PER_AGENT },
    ]);
  });

  it("reports NULL — not $0.00 — when nothing in the filtered set is priced", async () => {
    const page = await listInboxItems({
      orgId: ORG,
      now: now(),
      limit: 50,
      filters: { sourceAgent: UNPRICED_AGENT },
    });
    // The Pipeline headline row is also `watch`, so the filtered set is the 15
    // unpriceable cards plus it — all of them unpriced.
    expect(page.totalCount).toBe(UNPRICED_COUNT + 1);
    // THE C-5 LINE, on the aggregate this time.
    expect(page.exposureGroups).toEqual([]);
    expect(page.bands).toEqual([{ band: 1, count: UNPRICED_COUNT + 1 }]);
  });

  it("free-text search narrows the page AND the totals together", async () => {
    const page = await listInboxItems({
      orgId: ORG,
      now: now(),
      limit: 50,
      filters: { q: "unpriceable_1" },
    });
    // unpriceable_1 plus unpriceable_10..14 — a substring match, and the totals
    // agree with the rows rather than describing the whole tenant.
    expect(page.items.length).toBe(page.totalCount);
    expect(page.items.every((item) => item.reasonCode.startsWith("unpriceable_1"))).toBe(true);
  });
});

/** The five-key order, expressed once so the assertion cannot drift from
 *  `read.ts`'s `orderBy` by accident. */
function compareSortKey(
  a: { priorityRank: number; exposureBand: number; exposureCents: number | null; priorityAt: string; id: string },
  b: typeof a
): number {
  if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
  if (a.exposureBand !== b.exposureBand) return a.exposureBand - b.exposureBand;
  const ac = a.exposureCents;
  const bc = b.exposureCents;
  if (ac !== null && bc !== null && ac !== bc) return bc - ac; // DESC
  if (a.priorityAt !== b.priorityAt) return a.priorityAt < b.priorityAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
