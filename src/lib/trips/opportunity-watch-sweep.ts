import "server-only";

import { randomUUID } from "node:crypto";
import { captureError } from "@/lib/observe";
import { selectOrgPage, writeCursor } from "@/lib/inbox/tick-cursor";
import { withOrg } from "@/lib/with-org";
import {
  claimTripOpportunityWatchTx,
  expireTripOpportunityAlertsTx,
  findDueTripOpportunityWatchesTx,
  TRIP_OPPORTUNITY_WATCH_DUE_LIMIT,
} from "./opportunity-watch-schedule";
import {
  runClaimedTripOpportunityWatch,
  TRIP_OPPORTUNITY_WATCH_LEASE_TTL_MS,
  type TripOpportunityWatchRunResult,
  type TripOpportunityWatchRunnerDependencies,
} from "./opportunity-watch-runner";

export const TRIP_OPPORTUNITY_SWEEP_CURSOR_KEY =
  "cron:trip-opportunities:org-cursor";
export const TRIP_OPPORTUNITY_SWEEP_MAX_ORGS = 50;
export const TRIP_OPPORTUNITY_SWEEP_MAX_WATCHES = 20;
export const TRIP_OPPORTUNITY_SWEEP_BUDGET_MS = 240_000;
export const TRIP_OPPORTUNITY_SWEEP_START_HEADROOM_MS = 40_000;
export const TRIP_OPPORTUNITY_SWEEP_CONCURRENCY = 5;

export interface TripOpportunityWatchSweepOptions {
  clock?: () => number;
  budgetMs?: number;
  maxOrgs?: number;
  maxWatches?: number;
  onlyOrgId?: string;
  leaseOwner?: string;
  cursorKey?: string;
  runnerDependencies?: Partial<TripOpportunityWatchRunnerDependencies>;
}

export interface TripOpportunityWatchSweepResult {
  orgs: number;
  orgErrors: number;
  due: number;
  claimed: number;
  lostRaces: number;
  expired: number;
  alertsCreated: number;
  noMatch: number;
  failed: number;
  unsettled: number;
  runsSkippedForBudget: number;
  orgsSkippedForBudget: number;
  budgetExhausted: boolean;
  wrapped: boolean;
  runs: TripOpportunityWatchRunResult[];
}

interface MutableSweepCounts {
  due: number;
  claimed: number;
  lostRaces: number;
  expired: number;
  alertsCreated: number;
  noMatch: number;
  failed: number;
  unsettled: number;
  runsSkippedForBudget: number;
}

function isFailure(result: TripOpportunityWatchRunResult): boolean {
  return [
    "config_invalid",
    "source_invalid",
    "provider_unavailable",
    "rate_limited",
  ].includes(result.resultCode);
}

async function runOrgWatches(input: {
  orgId: string;
  now: Date;
  clock: () => number;
  deadlineAt: number;
  remainingWatchBudget: number;
  leaseOwner: string;
  runnerDependencies?: Partial<TripOpportunityWatchRunnerDependencies>;
  counts: MutableSweepCounts;
  runs: TripOpportunityWatchRunResult[];
}): Promise<{ fullyAttempted: boolean; attempted: number }> {
  input.counts.expired += await withOrg(input.orgId, (tx) =>
    expireTripOpportunityAlertsTx(tx, input.orgId, input.now)
  );
  const due = await withOrg(input.orgId, (tx) =>
    findDueTripOpportunityWatchesTx(
      tx,
      input.orgId,
      input.now,
      Math.min(
        TRIP_OPPORTUNITY_WATCH_DUE_LIMIT,
        Math.max(1, input.remainingWatchBudget)
      )
    )
  );
  input.counts.due += due.length;
  let next = 0;
  let attempted = 0;
  async function worker(): Promise<void> {
    while (next < due.length && attempted < input.remainingWatchBudget) {
      if (input.deadlineAt - input.clock() < TRIP_OPPORTUNITY_SWEEP_START_HEADROOM_MS) {
        return;
      }
      const watch = due[next];
      next += 1;
      attempted += 1;
      const claimAt = new Date(input.clock());
      const claimed = await withOrg(input.orgId, (tx) =>
        claimTripOpportunityWatchTx(tx, {
          orgId: input.orgId,
          watchId: watch.id,
          expectedVersion: watch.version,
          now: claimAt,
          leaseUntil: new Date(
            claimAt.getTime() + TRIP_OPPORTUNITY_WATCH_LEASE_TTL_MS
          ),
          leaseOwner: input.leaseOwner,
        })
      );
      if (!claimed) {
        input.counts.lostRaces += 1;
        continue;
      }
      input.counts.claimed += 1;
      try {
        const result = await runClaimedTripOpportunityWatch({
          orgId: input.orgId,
          watchId: watch.id,
          tripId: watch.tripId,
          expectedVersion: watch.version,
          leaseOwner: input.leaseOwner,
          now: input.now,
        }, input.runnerDependencies);
        input.runs.push(result);
        input.counts.alertsCreated += result.alertCount;
        if (result.resultCode === "no_match") input.counts.noMatch += 1;
        if (isFailure(result)) input.counts.failed += 1;
        if (!result.settled) input.counts.unsettled += 1;
      } catch (error) {
        input.counts.failed += 1;
        input.counts.unsettled += 1;
        captureError(error, {
          scope: "cron.trip-opportunities.watch",
          extra: { orgId: input.orgId, watchId: watch.id },
        });
      }
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(TRIP_OPPORTUNITY_SWEEP_CONCURRENCY, due.length) },
    () => worker()
  ));
  const fullyAttempted = attempted === due.length;
  if (!fullyAttempted) input.counts.runsSkippedForBudget += due.length - attempted;
  return { fullyAttempted, attempted };
}

/** Fair, bounded fan-out. Every tenant query/write is inside its own RLS scope. */
export async function runTripOpportunityWatchSweep(
  now: Date,
  options: TripOpportunityWatchSweepOptions = {}
): Promise<TripOpportunityWatchSweepResult> {
  const clock = options.clock ?? Date.now;
  const budgetMs = options.budgetMs ?? TRIP_OPPORTUNITY_SWEEP_BUDGET_MS;
  const maxOrgs = options.maxOrgs ?? TRIP_OPPORTUNITY_SWEEP_MAX_ORGS;
  const maxWatches = options.maxWatches ?? TRIP_OPPORTUNITY_SWEEP_MAX_WATCHES;
  const cursorKey = options.cursorKey ?? TRIP_OPPORTUNITY_SWEEP_CURSOR_KEY;
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new RangeError("Sweep budget must be positive.");
  if (!Number.isSafeInteger(maxWatches) || maxWatches < 1 || maxWatches > 100) {
    throw new RangeError("Sweep watch limit must be between 1 and 100.");
  }
  const startedAt = clock();
  const deadlineAt = startedAt + budgetMs;
  const leaseOwner = options.leaseOwner ??
    `trip-opportunities:${now.toISOString()}:${randomUUID()}`;
  const page = await selectOrgPage(maxOrgs, cursorKey, options.onlyOrgId);
  const counts: MutableSweepCounts = {
    due: 0,
    claimed: 0,
    lostRaces: 0,
    expired: 0,
    alertsCreated: 0,
    noMatch: 0,
    failed: 0,
    unsettled: 0,
    runsSkippedForBudget: 0,
  };
  const runs: TripOpportunityWatchRunResult[] = [];
  let orgs = 0;
  let orgErrors = 0;
  let orgsSkippedForBudget = 0;
  let fullyScanned = true;
  for (let index = 0; index < page.orgIds.length; index += 1) {
    if (
      counts.claimed >= maxWatches ||
      deadlineAt - clock() < TRIP_OPPORTUNITY_SWEEP_START_HEADROOM_MS
    ) {
      orgsSkippedForBudget = page.orgIds.length - index;
      fullyScanned = false;
      break;
    }
    const orgId = page.orgIds[index];
    let completedOrg = false;
    try {
      const org = await runOrgWatches({
        orgId,
        now,
        clock,
        deadlineAt,
        remainingWatchBudget: maxWatches - counts.claimed,
        leaseOwner,
        runnerDependencies: options.runnerDependencies,
        counts,
        runs,
      });
      completedOrg = org.fullyAttempted;
      if (!completedOrg) fullyScanned = false;
    } catch (error) {
      orgErrors += 1;
      completedOrg = true;
      captureError(error, { scope: "cron.trip-opportunities.org", extra: { orgId } });
    }
    orgs += 1;
    if (completedOrg && !options.onlyOrgId) await writeCursor(cursorKey, orgId);
    if (!completedOrg) break;
  }
  const wrapped =
    page.reachedEnd && fullyScanned && orgs === page.orgIds.length && orgs > 0;
  if (wrapped && !options.onlyOrgId) await writeCursor(cursorKey, null);
  return {
    orgs,
    orgErrors,
    ...counts,
    orgsSkippedForBudget,
    budgetExhausted: !fullyScanned,
    wrapped,
    runs,
  };
}
