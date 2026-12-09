/**
 * THE SCHEDULE REGISTRY — which graphs run, how often, and the lease primitives
 * that make "it ran" a measurement instead of a claim (INBOX plan R5).
 *
 * WHY THIS EXISTS. Two billing-check producers are driven
 * by an EXTERNAL scheduler (cron-job.org) that lives outside the repository:
 * `/api/cron/recon-agent` and `/api/cron/verify-agent`. Nothing in the repo can prove those
 * triggers still fire, and the measured consequence is the failure this PR
 * exists to kill: the recon sweep has ZERO `AgentRun` rows, ever. A schedule
 * that only exists in a third party's web UI is not a schedule, it is a rumour.
 *
 * `GraphSchedule` brings the cadence in-repo as a per-tenant row, and
 * `/api/cron/tick` (see `./tick.ts`) is the single in-repo driver that claims
 * due rows and runs their engines. The receipt is an `AgentRun` row per claimed
 * schedule, stamped with `graphKey` — the liveness clock the health surface
 * already reads (`docs/INBOX_CONTRACT.md` §8: `AgentRun` is deliberately NOT
 * renamed by this program, because a rename restarts that clock at zero).
 *
 * ── WHY THE AR AGENT IS NOT IN THIS REGISTRY ──────────────────────────────
 * The AR collections agent is DEMONSTRABLY already running on its existing
 * trigger (13 `AgentRun` rows measured before this PR was written). Adding it
 * here would give it two independent drivers whose only coordination is a lease
 * this registry does not hold over the other one — i.e. a second sender racing
 * the first. A working trigger is not a reason to add a competing one; the tick
 * exists for the graphs that have NO observed trigger at all. If AR is ever
 * migrated onto the tick, its external trigger must be turned off in the SAME
 * change, not before and not after.
 *
 * TENANCY. Every function here takes a `Prisma.TransactionClient` from the
 * caller's `withOrg(orgId, …)` — `GraphSchedule` is RLS-governed like every
 * other tenant table, and a bare `prisma.graphSchedule.*` would see zero rows
 * under the app role (DEFECT_LOG C-1).
 */
import "server-only";

import type { Prisma } from "@prisma/client";

/** The graphs the in-repo tick drives. Values are stored verbatim in
 *  `GraphSchedule.graphKey` AND in `AgentRun.graphKey`/`AgentRun.agent`, so
 *  renaming one is a data migration, not a refactor. */
export const INBOX_GRAPH_KEYS = ["recon-sweep", "verify-sweep"] as const;

export type InboxGraphKey = (typeof INBOX_GRAPH_KEYS)[number];

export interface InboxScheduleSpec {
  readonly graphKey: InboxGraphKey;
  /** Minutes between runs. The tick advances `nextRunAt` by exactly this. */
  readonly cadenceMinutes: number;
  /** Seeded value only — an operator disabling a row must survive a re-seed,
   *  which is why `ensureSchedulesForOrg` never UPDATES an existing row. */
  readonly enabled: boolean;
  /** Why this cadence, in one line, so a later change is an argument and not a
   *  guess. */
  readonly rationale: string;
}

/**
 * The seed cadences. They match what the external scheduler was asked to do —
 * this PR moves the cadence in-repo, it does not re-tune it. Re-tuning is a
 * separate, measurable change.
 */
export const INBOX_SCHEDULE_REGISTRY: readonly InboxScheduleSpec[] = [
  {
    graphKey: "recon-sweep",
    cadenceMinutes: 1440,
    enabled: true,
    rationale:
      "Daily re-sweep of open payment evidence — a load whose reference got fixed " +
      "yesterday matches today (runReconAgent's own module header).",
  },
  {
    graphKey: "verify-sweep",
    cadenceMinutes: 1440,
    enabled: true,
    rationale:
      "Daily verify pass over judgeable BILL loads; findings are derived from " +
      "documents that arrive on a human's timescale, not a minute's.",
  },
];

const SPEC_BY_KEY = new Map<InboxGraphKey, InboxScheduleSpec>(
  INBOX_SCHEDULE_REGISTRY.map((spec) => [spec.graphKey, spec])
);

export function inboxScheduleSpec(graphKey: string): InboxScheduleSpec | null {
  return SPEC_BY_KEY.get(graphKey as InboxGraphKey) ?? null;
}

export interface EnsureSchedulesResult {
  /** graphKeys this call inserted. */
  readonly created: InboxGraphKey[];
  /** graphKeys that already existed and were left EXACTLY as they were. */
  readonly existing: InboxGraphKey[];
}

/**
 * Idempotent seed of one tenant's schedule rows.
 *
 * IT NEVER UPDATES AN EXISTING ROW — `update: {}` is deliberate, not lazy.
 * The three columns a re-seed could plausibly "fix" are the three an operator
 * owns at runtime: `enabled` (a tenant deliberately paused), `nextRunAt` (the
 * tick's own cursor — rewriting it re-runs or delays a graph), and
 * `cadenceMinutes` (tuned against a measured runtime). A seed script that
 * silently re-enables a paused graph on the next deploy is the same class of
 * bug as a migration that re-opens closed cards. Changing a registry cadence
 * for an EXISTING org is therefore an explicit, reviewed ops action, not a side
 * effect of running the seeder again.
 *
 * `nextRunAt` is seeded to `now`, so a freshly seeded org is due on the very
 * next tick — the fastest possible proof that the driver works.
 */
export async function ensureSchedulesForOrg(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<EnsureSchedulesResult> {
  const created: InboxGraphKey[] = [];
  const existing: InboxGraphKey[] = [];

  for (const spec of INBOX_SCHEDULE_REGISTRY) {
    const before = await tx.graphSchedule.findUnique({
      where: { orgId_graphKey: { orgId, graphKey: spec.graphKey } },
      select: { id: true },
    });
    if (before) {
      existing.push(spec.graphKey);
      continue;
    }
    // upsert, not create: two seeders (or a seeder racing the first tick) must
    // not turn a duplicate into a thrown P2002 that aborts the whole org.
    await tx.graphSchedule.upsert({
      where: { orgId_graphKey: { orgId, graphKey: spec.graphKey } },
      create: {
        orgId,
        graphKey: spec.graphKey,
        cadenceMinutes: spec.cadenceMinutes,
        enabled: spec.enabled,
        nextRunAt: now,
      },
      update: {},
    });
    created.push(spec.graphKey);
  }

  return { created, existing };
}

/** A due, unleased schedule row the tick may attempt to claim. */
export interface DueSchedule {
  readonly id: string;
  readonly graphKey: string;
  readonly cadenceMinutes: number;
  readonly consecutiveFailures: number;
}

/**
 * Every enabled schedule whose `nextRunAt` has arrived, oldest first.
 *
 * This read is ADVISORY — it names candidates. The authority is `claimSchedule`
 * below, whose `updateMany` re-checks the same predicate atomically. A row that
 * passes here and fails there was claimed by a concurrent tick, which is the
 * normal, expected outcome of overlapping invocations.
 */
export async function findDueSchedules(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<DueSchedule[]> {
  return tx.graphSchedule.findMany({
    where: {
      orgId,
      enabled: true,
      nextRunAt: { lte: now },
      graphKey: { in: [...INBOX_GRAPH_KEYS] },
    },
    select: { id: true, graphKey: true, cadenceMinutes: true, consecutiveFailures: true },
    orderBy: { nextRunAt: "asc" },
  });
}

/**
 * Atomically take the lease on one schedule row.
 *
 * @returns true only when THIS caller won it (`count === 1`).
 *
 * THE `count` IS THE WHOLE MECHANISM. A discarded count is the measured
 * one-click-two-effects bug (`execute-command.ts:266-296`, quoted in
 * INBOX_CONTRACT §5.2); here it would be two concurrent ticks both running the
 * same engine for the same tenant. Under READ COMMITTED the loser of the row
 * lock re-evaluates this WHERE against the winner's committed row, sees a live
 * `leaseUntil`, and updates nothing.
 *
 * THE NULL BRANCH IS EXPLICIT ON PURPOSE (DEFECT_LOG C-1). `leaseUntil` is
 * nullable and a never-leased row has NULL there; `{ leaseUntil: { lt: now } }`
 * alone is a SQL comparison against NULL, which is UNKNOWN, not TRUE — it would
 * silently skip every schedule that has never run, i.e. exactly the rows this
 * PR exists to start running. `OR: [{ leaseUntil: null }, …]` is the fix and
 * `tick.db.test.ts` proves it against a real database.
 */
export async function claimSchedule(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    scheduleId: string;
    now: Date;
    leaseUntil: Date;
    leaseOwner: string;
  }
): Promise<boolean> {
  const claimed = await tx.graphSchedule.updateMany({
    where: {
      id: input.scheduleId,
      orgId: input.orgId,
      enabled: true,
      nextRunAt: { lte: input.now },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: input.now } }],
    },
    data: { leaseUntil: input.leaseUntil, leaseOwner: input.leaseOwner },
  });
  return claimed.count === 1;
}

export interface SettleScheduleInput {
  orgId: string;
  scheduleId: string;
  leaseOwner: string;
  /** The instant the tick froze for this pass. */
  now: Date;
  /** `AgentRun.id` of the run that just finished — the receipt, not a boolean. */
  lastRunId: string | null;
  /** When to run next. `now` means "resume on the very next tick" (the budget
   *  path); a cadence-advanced instant means the normal path. */
  nextRunAt: Date;
  /** "success" resets `consecutiveFailures`; "failure" increments it;
   *  "unchanged" (the budget path) touches neither — a run that ran out of
   *  wall clock did not fail, and counting it as a failure would eventually
   *  make a merely-slow graph look broken. */
  failureAccounting: "success" | "failure" | "unchanged";
  /** false leaves the lease in place to expire on its own — see `tick.ts` on
   *  why a still-running engine must keep holding it. */
  releaseLease: boolean;
}

/**
 * Close out a claimed schedule: advance the cursor, do the failure accounting,
 * and (usually) drop the lease.
 *
 * Guarded on `leaseOwner` so a tick whose lease already EXPIRED — the process
 * paused long enough for another tick to take over — cannot overwrite the new
 * owner's `nextRunAt` and hand it a second concurrent run. The same discipline
 * as `finishAgentRun`'s `status: "Running"` guard.
 */
export async function settleSchedule(
  tx: Prisma.TransactionClient,
  input: SettleScheduleInput
): Promise<boolean> {
  const settled = await tx.graphSchedule.updateMany({
    where: { id: input.scheduleId, orgId: input.orgId, leaseOwner: input.leaseOwner },
    data: {
      nextRunAt: input.nextRunAt,
      lastRunAt: input.now,
      lastRunId: input.lastRunId,
      ...(input.failureAccounting === "success"
        ? { consecutiveFailures: 0 }
        : input.failureAccounting === "failure"
          ? { consecutiveFailures: { increment: 1 } }
          : {}),
      ...(input.releaseLease ? { leaseUntil: null, leaseOwner: null } : {}),
    },
  });
  return settled.count === 1;
}

/** `nextRunAt` for a normal completion: strictly `cadenceMinutes` after the
 *  tick's frozen instant. Never "now + cadence measured at completion" — that
 *  lets a slow run drift the whole schedule later every day. */
export function advanceNextRunAt(now: Date, cadenceMinutes: number): Date {
  return new Date(now.getTime() + cadenceMinutes * 60_000);
}
