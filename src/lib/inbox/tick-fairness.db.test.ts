import { describe, it, expect, afterEach, beforeAll } from "vitest";
import { withOrg } from "../with-org";
import { INBOX_SCHEDULE_REGISTRY, ensureSchedulesForOrg } from "./schedules";
import { runInboxTick } from "./tick";
import {
  HAS_DB,
  RUN,
  deleteCursors,
  newOrg,
  readCursorValue,
  readSchedule,
  runners,
  seedSchedule,
  setCursor,
} from "./tick.db.fixture";

/**
 * THE TICK'S FAIRNESS, DEADLINE, TENANCY GATE AND SEEDING, AGAINST REAL POSTGRES.
 *
 * Sibling of `tick.db.test.ts` (which owns the lease, the receipt and the
 * budget); split for the 600-LOC ceiling, with the shared plumbing in
 * `tick.db.fixture.ts`.
 *
 * WHAT THIS FILE EXISTS TO PROVE
 *  1. FAIRNESS — the `AppConfig` keyset walk actually rotates, so a tail tenant
 *     is reached on the next invocation instead of starving behind the head
 *     (DEFECT_LOG D-2026-0719-9's standing prevention).
 *  2. THE DEADLINE, ON A FAKE CLOCK — the fan-out STOPS with platform headroom
 *     left, reports what it did not reach, checkpoints at the truncation point,
 *     and the next tick resumes exactly there. The same prevention names the
 *     fake-clock test explicitly, because a real-timeout test never runs.
 *  3. SEEDING — idempotent, and it never edits a row an operator owns.
 *
 * ORG SORT ORDER IS LOAD-BEARING HERE. The keyset walk is `id asc`, so the
 * cursor tests mint orgs with suffixes chosen to sit in a known position
 * relative to every other org this process creates.
 */

/** RUN-SCOPED CURSOR KEYS — never the production key. These tests exercise the
 *  real keyset walk, which WRITES a cursor; writing `cron:inbox-tick:org-cursor`
 *  itself would leave a live cursor in whatever database the suite is pointed
 *  at, and the next real tick would start mid-table and skip every tenant
 *  before it — a fairness bug introduced by the fairness test. */
const CURSOR_KEY_FAIR = `test:${RUN}:cursor-fair`;
const CURSOR_KEY_DEADLINE = `test:${RUN}:cursor-deadline`;

/** The fairness pair: the FIRST two ids after `CURSOR_BEFORE`, which is what
 *  makes the rotation assertion a proof rather than a coincidence. */
const ORG_A = `${RUN}a`;
const ORG_B = `${RUN}b`;
const CURSOR_BEFORE = RUN;

beforeAll(async () => {
  if (!HAS_DB) return;
  for (const suffix of ["a", "b"]) await newOrg(suffix);
});

afterEach(async () => {
  if (!HAS_DB) return;
  // Belt and braces on top of the run-scoped keys: nothing this file wrote
  // survives it, so a suite run cannot leave a cursor behind for anyone.
  await deleteCursors([CURSOR_KEY_FAIR, CURSOR_KEY_DEADLINE]);
});

describe.skipIf(!HAS_DB)("fairness cursor", () => {
  it("rotates: one org per invocation, and the next tick resumes at the tail", async () => {
    const now = new Date();
    for (const org of [ORG_A, ORG_B]) {
      await seedSchedule(org, "recon-sweep", {
        nextRunAt: new Date(now.getTime() - 1_000),
        cadenceMinutes: 30,
      });
    }
    await setCursor(CURSOR_KEY_FAIR, CURSOR_BEFORE);

    const servedFirst: string[] = [];
    const first = await runInboxTick(now, {
      maxOrgs: 1,
      leaseOwner: "fair-1",
      cursorKey: CURSOR_KEY_FAIR,
      runners: runners(async () => ({ status: "ran" })),
    });
    servedFirst.push(...first.results.map((r) => r.orgId));
    expect(servedFirst).toEqual([ORG_A]);
    expect(await readCursorValue(CURSOR_KEY_FAIR)).toBe(ORG_A);

    expect(first.ran).toBe(1);

    const second = await runInboxTick(now, {
      maxOrgs: 1,
      leaseOwner: "fair-2",
      cursorKey: CURSOR_KEY_FAIR,
      runners: runners(async () => ({ status: "ran" })),
    });
    // The tail tenant is served on the NEXT invocation instead of starving
    // behind the head one (D-2026-0719-9's standing prevention).
    expect(second.results.map((r) => r.orgId)).toEqual([ORG_B]);
    expect(second.ran).toBe(1);
  });
});

describe.skipIf(!HAS_DB)("the deadline (fake clock)", () => {
  it("stops scheduling at the budget, reports the unreached orgs, and resumes there next tick", async () => {
    const now = new Date();
    const orgs: string[] = [];
    for (const suffix of ["z1", "z2", "z3"]) orgs.push(await newOrg(suffix));
    for (const org of orgs) {
      await seedSchedule(org, "recon-sweep", {
        nextRunAt: new Date(now.getTime() - 1_000),
        cadenceMinutes: 60,
      });
    }
    // Cursor immediately before this block's three orgs, so the keyset walk
    // takes exactly them (every other org id in the table sorts outside).
    await setCursor(CURSOR_KEY_DEADLINE, `${RUN}z0`);

    // A CONTROLLED clock: one engine run burns 200 "ms" of a 150ms budget, so
    // the first org completes and the deadline is ALREADY spent when the loop
    // reaches the second (the check is made before scheduling a tenant, never
    // mid-tenant). No real time passes — the point of D-2026-0719-9's standing
    // prevention is a test that proves the fan-out STOPS, rather than asserting
    // a timeout it never reaches.
    let fakeNow = 0;
    const clock = () => fakeNow;
    const served: string[] = [];

    const first = await runInboxTick(now, {
      maxOrgs: 3,
      leaseOwner: "deadline-1",
      cursorKey: CURSOR_KEY_DEADLINE,
      clock,
      budgetMs: 150,
      minTimeboxMs: 1,
      runners: runners(async () => {
        fakeNow += 200;
        return { status: "ran" };
      }),
    });
    served.push(...first.results.map((r) => r.orgId));

    expect(served).toEqual([orgs[0]]);
    expect(first.ran).toBe(1);
    // The two tenants behind it are REPORTED, not silently truncated.
    expect(first.orgsSkippedForDeadline).toBe(2);
    // …and the run is therefore not a wrap: the cursor must survive.
    expect(first.wrapped).toBe(false);
    // CHECKPOINTED AT THE TRUNCATION POINT — the last org that actually ran.
    expect(await readCursorValue(CURSOR_KEY_DEADLINE)).toBe(orgs[0]);

    // The next invocation resumes exactly where the budget cut the last one off.
    let fakeNow2 = 0;
    const second = await runInboxTick(now, {
      maxOrgs: 2,
      leaseOwner: "deadline-2",
      cursorKey: CURSOR_KEY_DEADLINE,
      clock: () => fakeNow2,
      budgetMs: 250,
      minTimeboxMs: 1,
      runners: runners(async () => {
        fakeNow2 += 10;
        return { status: "ran" };
      }),
    });
    expect(second.results.map((r) => r.orgId)).toEqual([orgs[1], orgs[2]]);
    expect(second.orgsSkippedForDeadline).toBe(0);
    expect(second.ran).toBe(2);
  });

  it("stops starting DUE SCHEDULES inside an org once the budget is spent", async () => {
    const org = await newOrg("y1");
    const now = new Date();
    for (const graphKey of ["recon-sweep", "verify-sweep"]) {
      await seedSchedule(org, graphKey, {
        nextRunAt: new Date(now.getTime() - 1_000),
        cadenceMinutes: 60,
      });
    }

    let fakeNow = 0;
    const result = await runInboxTick(now, {
      onlyOrgId: org,
      leaseOwner: "deadline-inner",
      clock: () => fakeNow,
      budgetMs: 100,
      minTimeboxMs: 1,
      runners: runners(async () => {
        fakeNow += 100; // the first run alone spends the whole budget
        return { status: "ran" };
      }),
    });

    expect(result.ran).toBe(1);
    expect(result.runsSkippedForDeadline).toBe(1);
    // The two unstarted schedules keep their original nextRunAt and were never
    // leased, so the next tick picks them up immediately.
    const untouched = await withOrg(org, (tx) =>
      tx.graphSchedule.count({
        where: { orgId: org, lastRunAt: null, leaseUntil: null, leaseOwner: null },
      })
    );
    expect(untouched).toBe(1);
  });
});

describe.skipIf(!HAS_DB)("ensureSchedulesForOrg", () => {
  it("is idempotent: the second call creates nothing and edits nothing", async () => {
    const org = await newOrg("k");
    const now = new Date();

    const firstSeed = await withOrg(org, (tx) =>
      ensureSchedulesForOrg(tx, org, now)
    );
    expect(firstSeed.created.sort()).toEqual(
      INBOX_SCHEDULE_REGISTRY.map((s) => s.graphKey).sort()
    );

    // An operator pauses one graph and the tick advances another's cursor.
    const paused = await withOrg(org, (tx) =>
      tx.graphSchedule.update({
        where: { orgId_graphKey: { orgId: org, graphKey: "verify-sweep" } },
        data: { enabled: false, nextRunAt: new Date(now.getTime() + 999_000) },
        select: { id: true, enabled: true, nextRunAt: true },
      })
    );

    const secondSeed = await withOrg(org, (tx) =>
      ensureSchedulesForOrg(tx, org, new Date(now.getTime() + 60_000))
    );
    expect(secondSeed.created).toEqual([]);
    expect(secondSeed.existing.sort()).toEqual(INBOX_SCHEDULE_REGISTRY.map((s) => s.graphKey).sort());

    const rows = await withOrg(org, (tx) =>
      tx.graphSchedule.findMany({ where: { orgId: org }, select: { graphKey: true } })
    );
    expect(rows).toHaveLength(INBOX_SCHEDULE_REGISTRY.length);

    // The re-seed did NOT resurrect the paused graph — the whole point of
    // `update: {}`.
    const after = await readSchedule(org, paused.id);
    expect(after.nextRunAt.getTime()).toBe(paused.nextRunAt.getTime());
    const stillPaused = await withOrg(org, (tx) =>
      tx.graphSchedule.findUnique({
        where: { orgId_graphKey: { orgId: org, graphKey: "verify-sweep" } },
        select: { enabled: true },
      })
    );
    expect(stillPaused?.enabled).toBe(false);
  });
});
