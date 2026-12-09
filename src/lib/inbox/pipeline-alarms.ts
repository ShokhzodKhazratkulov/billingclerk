/**
 * Pipeline alarms are ordinary Pipeline-tier InboxItems with one open card per
 * (stream, alarm type). Fires and observed resolutions are fail-closed audited;
 * P2002 is the concurrent-fire no-op. See `docs/INBOX_CONTRACT.md` §8.
 */
import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  INBOX_AGENT_DELAYED_AFTER_MS,
  INBOX_EXTERNALLY_TRIGGERED_AGENTS,
  INBOX_SCHEDULED_LEGACY_AGENTS,
} from "@/lib/inbox/agent-roster";
import { logActionCritical } from "@/lib/audit-critical";
import { systemActor } from "@/lib/audit";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { withOrg } from "@/lib/with-org";
import { inboxDedupeKey } from "@/lib/inbox/contract";
import {
  INBOX_SIGNAL_STREAMS,
  AGENT_RUN_STREAM_KEYS,
  closeSignalWindowsInTx,
  type ClosedBucketObservation,
  type CloseSignalWindowsResult,
} from "@/lib/inbox/signals";
import {
  recomputeBaselinesInTx,
  weekdayBandOf,
  type StreamBaseline,
} from "@/lib/inbox/baselines";
import { inboxPriorityRank } from "@/lib/inbox/priority-rank";
import { registerInboxTickHook } from "@/lib/inbox/tick-hooks";
import {
  evaluateCapabilityHealth,
  evaluateGmailConnectionHealth,
  evaluateGraphScheduleHealth,
  type PipelineHealthEvaluation,
} from "@/lib/inbox/pipeline-health-evaluations";
// IDENTITY ONLY — `graph-ids.ts` imports no LangGraph and no engine, precisely
// so a producer can name a graph without loading one (DEFECT_LOG C-21).
import { DECIDE_GRAPH, decideThreadId } from "@/lib/graph/graphs/graph-ids";

export const ALARM_TYPES = [
  "drought",
  "degradation",
  "never_ran",
  "trigger_missing",
  "unconfigured",
] as const;
export type PipelineAlarmType = (typeof ALARM_TYPES)[number];

/**
 * Volume alarms require an explicit expectation per stream. None of today's
 * streams has an approved hourly output SLA, so the production orchestrators
 * do not compare their zero buckets to historical hourly medians. The generic
 * evaluator remains available for a future stream added here deliberately.
 */
export const VOLUME_ALARM_STREAM_KEYS: ReadonlySet<string> = new Set();

/** A fixed constant, never a fixed count: below 25% of a stream's own median
 *  catches a GRADUAL extraction decay a fixed-threshold rule would miss. */
export const DEGRADATION_RATIO = 0.25;

/** No schedule is declared anywhere for recon/verify/ar (`agent-roster.ts`'s
 *  own header explains why); reuse ITS floor rather than inventing a second
 *  "why 48h" number for the same absence of a ratified SLA. */
export const TRIGGER_MISSING_AFTER_MS = INBOX_AGENT_DELAYED_AFTER_MS;

export const PIPELINE_WATCH_AGENT = "watch";
export const PIPELINE_ALARM_KIND = "pipeline_alarm";
export const PIPELINE_ALARM_SOURCE_TYPE = "pipeline-stream";
export const PIPELINE_ALARM_ENTITY_TYPE = "PipelineStream";
/** Alarm decisions use the canonical `decide@v1` thread identity. */
export const PIPELINE_ALARM_GRAPH_KEY = DECIDE_GRAPH.graphKey;
export const PIPELINE_ALARM_GRAPH_VERSION = DECIDE_GRAPH.graphVersion;
/** Derived through the one tier→rank law, never a copied index. */
export const PIPELINE_ALARM_PRIORITY_RANK = inboxPriorityRank("Pipeline");

export interface PipelineAlarmEvent {
  streamKey: string;
  alarmType: PipelineAlarmType;
  itemId: string;
}

export interface PipelineAlarmSummary {
  fired: PipelineAlarmEvent[];
  resolved: PipelineAlarmEvent[];
}

function pipelineAlarmSourceId(streamKey: string, alarmType: PipelineAlarmType): string {
  return `${streamKey}:${alarmType}`;
}

/** Savepoint-isolated creation; only the card-create P2002 is swallowed. The
 * audit stays outside that catch and reopenedCount advances per episode. */
async function fireAlarm(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  streamKey: string,
  alarmType: PipelineAlarmType,
  detail: Record<string, unknown>
): Promise<string | null> {
  const id = randomUUID();
  const dedupeKey = inboxDedupeKey.pipeline(streamKey, alarmType);

  const priorResolved = await tx.inboxItem.findFirst({
    where: { orgId, sourceAgent: PIPELINE_WATCH_AGENT, dedupeKey, state: "Resolved" },
    orderBy: { resolvedAt: "desc" },
    select: { reopenedCount: true },
  });
  const reopenedCount = priorResolved ? priorResolved.reopenedCount + 1 : 0;

  await tx.$executeRaw`SAVEPOINT pipeline_alarm_fire`;
  let itemId: string;
  try {
    const item = await tx.inboxItem.create({
      data: {
        id,
        orgId,
        // The canonical scheme, minted by the ONE builder (R10). The id is
        // pre-generated above precisely so the thread id and the row agree.
        threadId: decideThreadId(orgId, id),
        graphKey: PIPELINE_ALARM_GRAPH_KEY,
        graphVersion: PIPELINE_ALARM_GRAPH_VERSION,
        sourceType: PIPELINE_ALARM_SOURCE_TYPE,
        sourceId: pipelineAlarmSourceId(streamKey, alarmType),
        sourceAgent: PIPELINE_WATCH_AGENT,
        sourceChannel: "agent",
        kind: PIPELINE_ALARM_KIND,
        reasonCode: alarmType,
        entityType: PIPELINE_ALARM_ENTITY_TYPE,
        entityId: streamKey,
        proposedBy: "rule",
        proposedArgs: detail as Prisma.InputJsonValue,
        priorityTier: "Pipeline",
        priorityRank: PIPELINE_ALARM_PRIORITY_RANK,
        priorityAt: now,
        sourceFingerprint: `v1:${streamKey}:${alarmType}`,
        dedupeKey,
        reopenedCount,
      },
      select: { id: true },
    });
    itemId = item.id;
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT pipeline_alarm_fire`;
    return null; // already an open card for this (stream, alarmType) — no-op.
  }

  // Outside the P2002 catch on purpose — see the function header.
  await logActionCritical(
    systemActor(orgId, "inbox-pipeline-watch"),
    {
      action: "inbox.pipeline_alarm.fire",
      entityType: "InboxItem",
      entityId: itemId,
      changes: { after: { streamKey, alarmType, reopenedCount, ...detail } },
    },
    tx
  );
  return itemId;
}

/**
 * Resolve the open alarm for (stream, alarmType), if one exists. Guarded with
 * `updateMany` + a `count === 1` check (never a discarded count — the
 * one-click-two-effects lesson, `execute-command.ts:266-296`) so a race
 * between two watch runs resolves the item exactly once and writes exactly
 * one critical audit row.
 */
async function resolveAlarm(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  streamKey: string,
  alarmType: PipelineAlarmType,
  observation: Record<string, unknown>,
  outcomeCode = "pipeline_recovered"
): Promise<string | null> {
  const dedupeKey = inboxDedupeKey.pipeline(streamKey, alarmType);
  // InboxItem.state is `String @default("Open")`, never NULL — the same
  // `<> 'Resolved'` predicate the two hand-written partial uniques use
  // (contract.ts TERMINAL_STATES doc), so `{ not: }` cannot silently drop a
  // row here.
  const open = await tx.inboxItem.findFirst({
    // prisma-not-ok: state is non-nullable, confirmed above.
    where: { orgId, sourceAgent: PIPELINE_WATCH_AGENT, dedupeKey, state: { not: "Resolved" } },
    select: { id: true },
  });
  if (!open) return null;

  const updated = await tx.inboxItem.updateMany({
    // prisma-not-ok: same non-nullable `state` column as the read above.
    where: { orgId, id: open.id, state: { not: "Resolved" } },
    data: {
      state: "Resolved",
      resolvedAt: now,
      observedAt: now,
      observedState: observation as Prisma.InputJsonValue,
      outcomeCode,
      outcomeVerifiedAt: now,
    },
  });
  if (updated.count !== 1) return null; // lost the race to a concurrent resolve.

  await logActionCritical(
    systemActor(orgId, "inbox-pipeline-watch"),
    {
      action: "inbox.pipeline_alarm.resolve",
      entityType: "InboxItem",
      entityId: open.id,
      changes: { after: { streamKey, alarmType, outcomeCode, ...observation } },
    },
    tx
  );
  return open.id;
}

/** Drought/Degradation over the buckets a `closeSignalWindows` call JUST
 *  closed, evaluated in the chronological order they were closed so a
 *  backlog that both relapses and recovers within one call lands correctly.
 *  Exported (alongside its two roster-driven siblings below) so the DB tests
 *  can exercise one alarm type at a time against a synthetic
 *  bucket/baseline, without seeding a full 14-day history through the whole
 *  `runInboxSignalWatch` orchestrator for every case. */
export async function evaluateClosedBucketAlarms(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  closed: readonly ClosedBucketObservation[],
  baselines: readonly StreamBaseline[]
): Promise<PipelineAlarmSummary> {
  const baselineByKey = new Map(baselines.map((b) => [`${b.streamKey}::${b.weekdayBand}`, b]));
  const fired: PipelineAlarmEvent[] = [];
  const resolved: PipelineAlarmEvent[] = [];

  for (const bucket of closed) {
    const band = weekdayBandOf(bucket.bucketStart);
    const baseline = baselineByKey.get(`${bucket.streamKey}::${band}`);
    // No history → no alarm (`docs/INBOX_CONTRACT.md` §8): a new org, or a
    // stream too young to have a trusted median, must never be paged.
    if (!baseline || baseline.belowFloor) continue;

    const detail = {
      bucketStart: bucket.bucketStart.toISOString(),
      observedCount: bucket.observedCount,
      medianCount: baseline.medianCount,
      weekdayBand: band,
      sampleDays: baseline.sampleDays,
    };

    const isDrought = bucket.observedCount === 0 && baseline.medianCount >= 1;
    const isDegradation =
      !isDrought &&
      baseline.medianCount > 0 &&
      bucket.observedCount < Math.ceil(baseline.medianCount * DEGRADATION_RATIO);

    if (isDrought) {
      const id = await fireAlarm(tx, orgId, now, bucket.streamKey, "drought", detail);
      if (id) fired.push({ streamKey: bucket.streamKey, alarmType: "drought", itemId: id });
      continue;
    }
    if (isDegradation) {
      const id = await fireAlarm(tx, orgId, now, bucket.streamKey, "degradation", detail);
      if (id) fired.push({ streamKey: bucket.streamKey, alarmType: "degradation", itemId: id });
      continue;
    }
    // Neither condition holds — a bucket back at or above its baseline is the
    // POSITIVE OBSERVATION that resolves either open alarm type for this
    // stream (§6's asymmetry: recovery closes, a merely-less-bad bucket does
    // not, which is exactly what "neither condition holds" already encodes).
    //
    // `observedCount > 0` is NOT redundant with `>= medianCount` (adversarial
    // review HIGH finding on 1986884c): `baselines.ts` now excludes zero
    // buckets from the median, so a genuinely dead stream's medianCount is
    // itself 0 for lack of any non-zero sample. Without this guard a ZERO
    // bucket would satisfy `0 >= 0` and resolve an open drought as
    // "pipeline_recovered" with a critical audit ASSERTING recovery that
    // never happened — the exact D3 violation (§7: "absence of evidence may
    // not" close a card) auto-resolve exists to forbid. `medianCount > 0` is
    // belt-and-braces for the same reason, defending the invariant even if a
    // future baseline change reintroduces a zero-inclusive median.
    if (baseline.medianCount > 0 && bucket.observedCount > 0 && bucket.observedCount >= baseline.medianCount) {
      for (const alarmType of ["drought", "degradation"] as const) {
        const id = await resolveAlarm(tx, orgId, now, bucket.streamKey, alarmType, detail);
        if (id) resolved.push({ streamKey: bucket.streamKey, alarmType, itemId: id });
      }
    }
  }
  return { fired, resolved };
}

/** NeverRan: zero LIFETIME `AgentRun` rows for an externally-triggered agent.
 *  Tick-driven graphs are evaluated from `GraphSchedule.lastRunId` below;
 *  retaining their old specialist identities here would create two competing
 *  liveness clocks for the same work.
 *
 *  NEW-ORG FLOOR (LOW finding, adversarial review on 1986884c): a brand-new
 *  org has, by definition, zero lifetime `AgentRun` rows for every agent
 *  until its first onboarding pass completes — without a floor this alarm
 *  would page the SAME instant every org is created, which is exactly the
 *  "must not be paged for having no history" doctrine `docs/INBOX_CONTRACT.md`
 *  §8 states for the baseline's `sampleDays` floor, applied here to org age
 *  instead of signal history. Reuses `TRIGGER_MISSING_AFTER_MS` rather than a
 *  second "why this number" constant for the same absence of a ratified SLA. */
export async function evaluateNeverRan(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<PipelineAlarmSummary> {
  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { createdAt: true } });
  if (org && now.getTime() - org.createdAt.getTime() < TRIGGER_MISSING_AFTER_MS) {
    return { fired: [], resolved: [] };
  }

  const fired: PipelineAlarmEvent[] = [];
  const resolved: PipelineAlarmEvent[] = [];
  for (const agent of INBOX_EXTERNALLY_TRIGGERED_AGENTS) {
    const streamKey = AGENT_RUN_STREAM_KEYS[agent] ?? `agent_run.${agent}`;
    const everRan = await tx.agentRun.count({ where: { orgId, agent } });
    const detail = { agent, everRan };
    if (everRan === 0) {
      const id = await fireAlarm(tx, orgId, now, streamKey, "never_ran", detail);
      if (id) fired.push({ streamKey, alarmType: "never_ran", itemId: id });
    } else {
      const id = await resolveAlarm(tx, orgId, now, streamKey, "never_ran", detail);
      if (id) resolved.push({ streamKey, alarmType: "never_ran", itemId: id });
    }
  }
  return { fired, resolved };
}

/** TriggerMissing for the remaining external AR trigger. Tick-driven work is
 *  checked from its declared schedule and receipt in the same function. */
export async function evaluateTriggerMissing(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<PipelineAlarmSummary> {
  const fired: PipelineAlarmEvent[] = [];
  const resolved: PipelineAlarmEvent[] = [];
  for (const agent of INBOX_EXTERNALLY_TRIGGERED_AGENTS) {
    const streamKey = AGENT_RUN_STREAM_KEYS[agent] ?? `agent_run.${agent}`;
    const earliest = await tx.inboxSignal.findFirst({
      where: { orgId, streamKey },
      orderBy: { bucketStart: "asc" },
      select: { bucketStart: true },
    });
    if (!earliest) continue; // never observed at all yet — nothing to measure.
    if (now.getTime() - earliest.bucketStart.getTime() < TRIGGER_MISSING_AFTER_MS) continue;

    const latestNonzero = await tx.inboxSignal.findFirst({
      where: { orgId, streamKey, observedCount: { gt: 0 } },
      orderBy: { bucketStart: "desc" },
      select: { bucketStart: true },
    });
    const gapMs = latestNonzero ? now.getTime() - latestNonzero.bucketStart.getTime() : Infinity;
    const detail = {
      agent,
      lastActivityAt: latestNonzero ? latestNonzero.bucketStart.toISOString() : null,
      gapMs: Number.isFinite(gapMs) ? gapMs : null,
    };
    if (gapMs >= TRIGGER_MISSING_AFTER_MS) {
      const id = await fireAlarm(tx, orgId, now, streamKey, "trigger_missing", detail);
      if (id) fired.push({ streamKey, alarmType: "trigger_missing", itemId: id });
    } else {
      const id = await resolveAlarm(tx, orgId, now, streamKey, "trigger_missing", detail);
      if (id) resolved.push({ streamKey, alarmType: "trigger_missing", itemId: id });
    }
  }
  const scheduled = await applyHealthEvaluations(
    tx,
    orgId,
    now,
    await evaluateGraphScheduleHealth(tx, orgId, now)
  );
  return mergeSummaries({ fired, resolved }, scheduled);
}

async function applyHealthEvaluations(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  evaluations: readonly PipelineHealthEvaluation[]
): Promise<PipelineAlarmSummary> {
  const fired: PipelineAlarmEvent[] = [];
  const resolved: PipelineAlarmEvent[] = [];
  for (const evaluation of evaluations) {
    if (evaluation.verdict === "hold") continue;
    if (evaluation.verdict === "fire") {
      const id = await fireAlarm(
        tx,
        orgId,
        now,
        evaluation.streamKey,
        evaluation.alarmType,
        evaluation.detail
      );
      if (id) {
        fired.push({
          streamKey: evaluation.streamKey,
          alarmType: evaluation.alarmType,
          itemId: id,
        });
      }
      continue;
    }
    const id = await resolveAlarm(
      tx,
      orgId,
      now,
      evaluation.streamKey,
      evaluation.alarmType,
      evaluation.detail,
      evaluation.resolveOutcomeCode
    );
    if (id) {
      resolved.push({
        streamKey: evaluation.streamKey,
        alarmType: evaluation.alarmType,
        itemId: id,
      });
    }
  }
  return { fired, resolved };
}

/** Close alarms whose premise was retired. This is an explicit policy change,
 *  not a fabricated observation that the underlying stream recovered. */
export async function retireUndeclaredVolumeAlarms(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<PipelineAlarmSummary> {
  const resolved: PipelineAlarmEvent[] = [];
  for (const stream of INBOX_SIGNAL_STREAMS) {
    if (VOLUME_ALARM_STREAM_KEYS.has(stream.streamKey)) continue;
    for (const alarmType of ["drought", "degradation"] as const) {
      const id = await resolveAlarm(
        tx,
        orgId,
        now,
        stream.streamKey,
        alarmType,
        { policy: "no_declared_hourly_volume_expectation" },
        "alarm_policy_retired"
      );
      if (id) resolved.push({ streamKey: stream.streamKey, alarmType, itemId: id });
    }
  }
  return { fired: [], resolved };
}

async function retireScheduledLegacyAlarms(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<PipelineAlarmSummary> {
  const resolved: PipelineAlarmEvent[] = [];
  for (const agent of INBOX_SCHEDULED_LEGACY_AGENTS) {
    const streamKey = AGENT_RUN_STREAM_KEYS[agent] ?? `agent_run.${agent}`;
    for (const alarmType of ["never_ran", "trigger_missing"] as const) {
      const id = await resolveAlarm(
        tx,
        orgId,
        now,
        streamKey,
        alarmType,
        { policy: "replaced_by_graph_schedule_receipt", agent },
        "alarm_policy_replaced"
      );
      if (id) resolved.push({ streamKey, alarmType, itemId: id });
    }
  }
  return { fired: [], resolved };
}

export async function evaluateUnconfiguredCapabilities(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<PipelineAlarmSummary> {
  return applyHealthEvaluations(tx, orgId, now, [
    ...(await evaluateCapabilityHealth()),
    ...(await evaluateGmailConnectionHealth(tx, orgId, now)),
  ]);
}

/** The production policy shared by the direct watcher and `watch@v1`. */
export async function evaluateOperationalPipelineAlarms(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<PipelineAlarmSummary> {
  const volumeRetired = await retireUndeclaredVolumeAlarms(tx, orgId, now);
  const legacyRetired = await retireScheduledLegacyAlarms(tx, orgId, now);
  const neverRan = await evaluateNeverRan(tx, orgId, now);
  const triggerMissing = await evaluateTriggerMissing(tx, orgId, now);
  const capabilities = await evaluateUnconfiguredCapabilities(tx, orgId, now);
  return mergeSummaries(
    volumeRetired,
    legacyRetired,
    neverRan,
    triggerMissing,
    capabilities
  );
}

function mergeSummaries(...parts: PipelineAlarmSummary[]): PipelineAlarmSummary {
  return {
    fired: parts.flatMap((p) => p.fired),
    resolved: parts.flatMap((p) => p.resolved),
  };
}

export interface RunInboxSignalWatchResult {
  orgId: string;
  close: CloseSignalWindowsResult;
  alarms: PipelineAlarmSummary;
}

export interface RunInboxSignalWatchOptions {
  /** Wall-clock budget for the window-close phase only. */
  budgetMs?: number;
}

/** Atomic direct watcher used by the daily fallback sweep. */
export async function runInboxSignalWatch(
  orgId: string,
  now: Date,
  options: RunInboxSignalWatchOptions = {}
): Promise<RunInboxSignalWatchResult> {
  return withOrg(orgId, async (tx) => {
    const close = await closeSignalWindowsInTx(tx, orgId, now, { budgetMs: options.budgetMs });
    const volumeClosed = close.closed.filter((bucket) =>
      VOLUME_ALARM_STREAM_KEYS.has(bucket.streamKey)
    );
    const volumeKeys = [...VOLUME_ALARM_STREAM_KEYS];
    const baselines =
      volumeKeys.length === 0 ? [] : await recomputeBaselinesInTx(tx, orgId, volumeKeys, now);
    const bucketAlarms = await evaluateClosedBucketAlarms(
      tx,
      orgId,
      now,
      volumeClosed,
      baselines
    );
    const operational = await evaluateOperationalPipelineAlarms(tx, orgId, now);
    return { orgId, close, alarms: mergeSummaries(bucketAlarms, operational) };
  });
}

/** Tick hook is budget-bounded; the daily direct sweep remains the fallback. */
export const PIPELINE_SIGNAL_WATCH_TICK_HOOK_NAME = "pipeline-signal-watch";
export const PIPELINE_SIGNAL_WATCH_TICK_HOOK_BUDGET_MS = 2_000;

/** Call-time graph import preserves the C-21 quarantine boundary. */
registerInboxTickHook({
  name: PIPELINE_SIGNAL_WATCH_TICK_HOOK_NAME,
  run: async ({ orgId, now, remainingMs }) => {
    const budgetMs = Math.max(
      0,
      Math.min(
        PIPELINE_SIGNAL_WATCH_TICK_HOOK_BUDGET_MS,
        remainingMs ?? PIPELINE_SIGNAL_WATCH_TICK_HOOK_BUDGET_MS
      )
    );
    const { runWatchGraph } = await import("@/lib/graph/graphs/watch");
    await runWatchGraph({ orgId, now, closeBudgetMs: budgetMs });
  },
});
