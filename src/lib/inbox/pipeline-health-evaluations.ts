import "server-only";

import type { Prisma } from "@prisma/client";
import { isOpenRouterDocumentConfigured } from "@/lib/ai/openrouter";
import { getAutomationPrefs, type AutomationPrefs } from "@/lib/automation-prefs";
import { INBOX_AGENT_DELAYED_AFTER_MS } from "@/lib/inbox/agent-roster";
import { INBOX_SCHEDULE_REGISTRY, type InboxGraphKey } from "@/lib/inbox/schedules";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";

export const GRAPH_SCHEDULE_STREAM_PREFIX = "graph_schedule.";
export const CAPABILITY_STREAM_PREFIX = "capability.";
export const MIN_SCHEDULE_GRACE_MS = 15 * 60_000;

export type PipelineHealthAlarmType = "trigger_missing" | "unconfigured";

export interface PipelineHealthEvaluation {
  readonly streamKey: string;
  readonly alarmType: PipelineHealthAlarmType;
  readonly verdict: "fire" | "resolve" | "hold";
  readonly detail: Record<string, unknown>;
  readonly resolveOutcomeCode?: string;
}

function automationEnabledForGraph(
  graphKey: InboxGraphKey,
  prefs: AutomationPrefs
): boolean {
  return graphKey === "recon-sweep" ? prefs.reconAgent : prefs.verifyAgent;
}

function scheduleStreamKey(graphKey: string): string {
  return `${GRAPH_SCHEDULE_STREAM_PREFIX}${graphKey}`;
}

function scheduleGraceMs(cadenceMinutes: number): number {
  return Math.max(MIN_SCHEDULE_GRACE_MS, cadenceMinutes * 60_000);
}

/**
 * Derive liveness from the schedule and its receipt. A schedule row says when
 * work was due; `lastRunId` must point at the `AgentRun` that proves what
 * happened. Hourly output volume is deliberately absent from this policy.
 */
export async function evaluateGraphScheduleHealth(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<PipelineHealthEvaluation[]> {
  const [prefs, org, schedules] = await Promise.all([
    getAutomationPrefs(orgId, tx),
    tx.organization.findUnique({ where: { id: orgId }, select: { createdAt: true } }),
    tx.graphSchedule.findMany({
      where: { orgId, graphKey: { in: INBOX_SCHEDULE_REGISTRY.map((spec) => spec.graphKey) } },
      select: {
        graphKey: true,
        cadenceMinutes: true,
        enabled: true,
        nextRunAt: true,
        lastRunAt: true,
        lastRunId: true,
        leaseUntil: true,
        consecutiveFailures: true,
      },
    }),
  ]);
  const scheduleByKey = new Map(schedules.map((schedule) => [schedule.graphKey, schedule]));
  const receiptIds = schedules.flatMap((schedule) =>
    schedule.lastRunId === null ? [] : [schedule.lastRunId]
  );
  const receipts =
    receiptIds.length === 0
      ? []
      : await tx.agentRun.findMany({
          where: { orgId, id: { in: receiptIds } },
          select: {
            id: true,
            status: true,
            startedAt: true,
            heartbeatAt: true,
            finishedAt: true,
            errorCode: true,
            budgetExhausted: true,
          },
        });
  const receiptById = new Map(receipts.map((receipt) => [receipt.id, receipt]));
  const orgOldEnough =
    org !== null && now.getTime() - org.createdAt.getTime() >= INBOX_AGENT_DELAYED_AFTER_MS;
  const evaluations: PipelineHealthEvaluation[] = [];

  for (const spec of INBOX_SCHEDULE_REGISTRY) {
    const streamKey = scheduleStreamKey(spec.graphKey);
    const schedule = scheduleByKey.get(spec.graphKey);
    const automationEnabled = automationEnabledForGraph(spec.graphKey, prefs);

    if (!schedule) {
      if (automationEnabled && orgOldEnough) {
        evaluations.push({
          streamKey,
          alarmType: "trigger_missing",
          verdict: "fire",
          detail: { graphKey: spec.graphKey, reason: "schedule_missing" },
        });
      } else {
        evaluations.push({
          streamKey,
          alarmType: "trigger_missing",
          verdict: "hold",
          detail: { graphKey: spec.graphKey, reason: "schedule_not_expected_yet" },
        });
      }
      continue;
    }

    if (!schedule.enabled || !automationEnabled) {
      evaluations.push({
        streamKey,
        alarmType: "trigger_missing",
        verdict: "resolve",
        resolveOutcomeCode: "schedule_disabled",
        detail: {
          graphKey: spec.graphKey,
          scheduleEnabled: schedule.enabled,
          automationEnabled,
        },
      });
      continue;
    }

    const graceMs = scheduleGraceMs(schedule.cadenceMinutes);
    const overdueByMs = now.getTime() - schedule.nextRunAt.getTime();
    const overdue = overdueByMs > graceMs;
    const baseDetail = {
      graphKey: spec.graphKey,
      cadenceMinutes: schedule.cadenceMinutes,
      graceMs,
      nextRunAt: schedule.nextRunAt.toISOString(),
      lastRunAt: schedule.lastRunAt?.toISOString() ?? null,
      leaseUntil: schedule.leaseUntil?.toISOString() ?? null,
      consecutiveFailures: schedule.consecutiveFailures,
    };

    if (schedule.lastRunId === null) {
      evaluations.push({
        streamKey,
        alarmType: "trigger_missing",
        verdict: overdue ? "fire" : "hold",
        detail: { ...baseDetail, reason: overdue ? "receipt_missing" : "awaiting_first_due" },
      });
      continue;
    }

    const receipt = receiptById.get(schedule.lastRunId);
    if (!receipt) {
      evaluations.push({
        streamKey,
        alarmType: "trigger_missing",
        verdict: "fire",
        detail: { ...baseDetail, reason: "receipt_row_missing" },
      });
      continue;
    }

    const receiptDetail = {
      ...baseDetail,
      receiptStatus: receipt.status,
      receiptStartedAt: receipt.startedAt.toISOString(),
      receiptFinishedAt: receipt.finishedAt?.toISOString() ?? null,
      receiptErrorCode: receipt.errorCode,
      budgetExhausted: receipt.budgetExhausted,
    };

    if (receipt.status === "Skipped" && receipt.errorCode === "unknown_graph_key") {
      evaluations.push({
        streamKey,
        alarmType: "trigger_missing",
        verdict: "fire",
        detail: { ...receiptDetail, reason: "unknown_graph_key" },
      });
      continue;
    }

    if (receipt.status === "Succeeded" || receipt.status === "Skipped") {
      evaluations.push({
        streamKey,
        alarmType: "trigger_missing",
        verdict: overdue ? "fire" : "resolve",
        detail: { ...receiptDetail, reason: overdue ? "schedule_overdue" : "receipt_observed" },
      });
      continue;
    }

    if (receipt.status === "Running") {
      const lastActivity = receipt.heartbeatAt ?? receipt.startedAt;
      const stale = now.getTime() - lastActivity.getTime() > graceMs;
      evaluations.push({
        streamKey,
        alarmType: "trigger_missing",
        verdict: stale ? "fire" : "hold",
        detail: {
          ...receiptDetail,
          reason: stale ? "run_stale" : "run_in_progress",
          lastActivityAt: lastActivity.toISOString(),
        },
      });
      continue;
    }

    evaluations.push({
      streamKey,
      alarmType: "trigger_missing",
      verdict: "fire",
      detail: {
        ...receiptDetail,
        reason:
          receipt.status === "Failed"
            ? "run_failed"
            : receipt.status === "Partial"
              ? "run_partial"
              : "unknown_receipt_status",
      },
    });
  }

  return evaluations;
}

/** Missing runtime capabilities are explicit cards, never silent console-only skips. */
export async function evaluateCapabilityHealth(): Promise<PipelineHealthEvaluation[]> {
  const intelligenceEnabled = process.env.INBOX_INTELLIGENCE_ENABLED !== "off";
  const openRouterConfigured = isOpenRouterDocumentConfigured();

  return [
    {
      streamKey: `${CAPABILITY_STREAM_PREFIX}openrouter`,
      alarmType: "unconfigured",
      verdict: intelligenceEnabled && !openRouterConfigured ? "fire" : "resolve",
      resolveOutcomeCode: intelligenceEnabled ? "capability_configured" : "capability_disabled",
      detail: {
        capability: "openrouter",
        requiredBy: ["inbox_intelligence"],
        featureEnabled: intelligenceEnabled,
        configured: openRouterConfigured,
      },
    },
  ];
}

export const GMAIL_CAPABILITY_STREAM = `${CAPABILITY_STREAM_PREFIX}gmail`;
/** A Gmail push watch that lapsed this long ago means no message is being delivered. The
 *  renewal job re-arms watches daily; an hour of slack keeps a renewal in flight from paging. */
export const GMAIL_WATCH_LAPSE_GRACE_MS = 60 * 60_000;

export interface GmailConnectionHealthRow {
  readonly emailAddress: string;
  readonly status: string;
  readonly lastSyncAt: Date | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorAt: Date | null;
  readonly watchExpiresAt: Date | null;
}

/**
 * A connected mailbox that can no longer be read is a LOST capability, and it must be a card.
 *
 * MEASURED 2026-09-10 (billing audit): jkxlogistics@gmail.com went `ReauthRequired`
 * (`oauth_invalid_grant`) on 2026-08-27 21:19 UTC and stayed there 14 days. Nothing alarmed:
 * this module checked only OpenRouter (the IMAP credential check was retired with IMAP and no
 * OAuth-connection check replaced it), and the one volume detector that could have seen the
 * silence is disabled (`VOLUME_ALARM_STREAM_KEYS` is empty). Every remittance sent in those two
 * weeks went unread while the billing screen looked calm (DEFECT_LOG C-16: silence is not
 * success).
 *
 * Pure. Fires when ANY non-revoked connection is ReauthRequired/Error, or Active with a push
 * watch that lapsed past the grace window. A mailbox the owner deliberately disconnected
 * (Revoked) is not an alarm; an org that never connected Gmail resolves as disabled.
 */
export function evaluateGmailConnections(
  rows: readonly GmailConnectionHealthRow[],
  now: Date
): PipelineHealthEvaluation {
  const live = rows.filter((r) => r.status !== GMAIL_CONNECTION_STATUSES.REVOKED);
  const lapsed = (r: GmailConnectionHealthRow) =>
    r.status === GMAIL_CONNECTION_STATUSES.ACTIVE &&
    r.watchExpiresAt !== null &&
    r.watchExpiresAt.getTime() < now.getTime() - GMAIL_WATCH_LAPSE_GRACE_MS;
  const broken = live.filter(
    (r) =>
      r.status === GMAIL_CONNECTION_STATUSES.REAUTH_REQUIRED ||
      r.status === GMAIL_CONNECTION_STATUSES.ERROR ||
      lapsed(r)
  );
  const base = { capability: "gmail", requiredBy: ["payment_intake", "recon"] };
  if (broken.length > 0) {
    return {
      streamKey: GMAIL_CAPABILITY_STREAM,
      alarmType: "unconfigured",
      verdict: "fire",
      detail: {
        ...base,
        mailboxes: broken.map((r) => ({
          emailAddress: r.emailAddress,
          status: lapsed(r) ? "WatchLapsed" : r.status,
          lastSyncAt: r.lastSyncAt?.toISOString() ?? null,
          lastErrorCode: r.lastErrorCode,
          lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
          watchExpiresAt: r.watchExpiresAt?.toISOString() ?? null,
        })),
      },
    };
  }
  if (live.some((r) => r.status === GMAIL_CONNECTION_STATUSES.CONNECTING)) {
    // An OAuth grant mid-setup: neither healthy nor broken yet.
    return { streamKey: GMAIL_CAPABILITY_STREAM, alarmType: "unconfigured", verdict: "hold", detail: base };
  }
  return {
    streamKey: GMAIL_CAPABILITY_STREAM,
    alarmType: "unconfigured",
    verdict: "resolve",
    resolveOutcomeCode: live.length > 0 ? "capability_configured" : "capability_disabled",
    detail: { ...base, connected: live.length },
  };
}

/** Read this org's Gmail connections (no token columns) and judge them. RLS-scoped tx. */
export async function evaluateGmailConnectionHealth(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<PipelineHealthEvaluation[]> {
  const rows = await tx.gmailConnection.findMany({
    where: { orgId },
    select: {
      emailAddress: true,
      status: true,
      lastSyncAt: true,
      lastErrorCode: true,
      lastErrorAt: true,
      watchExpiresAt: true,
    },
  });
  return [evaluateGmailConnections(rows, now)];
}
