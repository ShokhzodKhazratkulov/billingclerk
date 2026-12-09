/** Durable, aggregate-only control state for the service-wide Inbox driver.
 * GraphSchedule and AgentRun retain tenant work and receipts under their RLS.
 * This single AppConfig record owns only dispatch, recovery and the worker lease.
 */
import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import prisma from "@/lib/db";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";

export const TICK_DISPATCH_KEY = "cron:inbox-tick:dispatch-v1";
export const TICK_CADENCE_MS = 10 * 60_000;
// Outlives the 300s Vercel invocation, but expires before the next 10m trigger.
export const TICK_WORKER_LEASE_MS = 330_000;
const QUEUED_STALE_MS = 60_000;
const timestamp = z.number().int().nonnegative();
const receiptSchema = z.object({
  version: z.literal(1),
  runId: z.string().uuid(),
  status: z.enum(["queued", "running", "completed", "failed"]),
  requestedAt: timestamp,
  leaseUntil: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  // Sticky until a worker actually completes. Acceptance never clears failure.
  failure: z.enum(["worker_failed", "worker_expired", "dispatch_abandoned"]).nullable(),
}).strict();
export type TickDispatchReceipt = z.infer<typeof receiptSchema>;

interface DispatchOptions {
  /** Isolate actual-database tests from the production control record. */
  key?: string;
  now?: Date;
}

async function changeReceipt<T>(
  key: string,
  change: (current: TickDispatchReceipt | null) => {
    next?: TickDispatchReceipt;
    result: T;
  },
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('lock_timeout', '1500ms', true), set_config('statement_timeout', '3000ms', true)`;
    await takeAdvisoryXactLock(tx, key);
    const row = await tx.appConfig.findUnique({ where: { key }, select: { value: true } });
    // Corruption is an error, never permission to discard an unknown live lease.
    const current = row ? receiptSchema.parse(JSON.parse(row.value)) : null;
    const { next, result } = change(current);
    if (next) {
      const value = JSON.stringify(receiptSchema.parse(next));
      await tx.appConfig.upsert({
        where: { key },
        create: { key, value, isSecret: true },
        update: { value, isSecret: true },
      });
    }
    return result;
  }, { maxWait: 1_000, timeout: 4_000 });
}

/** Persist acceptance before the HTTP response. Concurrent requests share one
 * receipt; a lost callback/expired invocation is replaced with a fenced retry. */
export function requestInboxTick(options: DispatchOptions = {}): Promise<TickDispatchReceipt> {
  const now = (options.now ?? new Date()).getTime();
  return changeReceipt(options.key ?? TICK_DISPATCH_KEY, (current) => {
    if (current?.status === "running" && (current.leaseUntil ?? 0) > now) {
      return { result: current };
    }
    if (current?.status === "queued" && now - current.requestedAt < QUEUED_STALE_MS) {
      return { result: current };
    }
    if (current?.status === "completed" &&
        Math.floor(current.requestedAt / TICK_CADENCE_MS) === Math.floor(now / TICK_CADENCE_MS)) {
      return { result: current };
    }
    const failure = current?.status === "running" ? "worker_expired"
      : current?.status === "queued" ? "dispatch_abandoned"
      : current?.failure ?? null;
    const next: TickDispatchReceipt = {
      version: 1, runId: randomUUID(), status: "queued", requestedAt: now,
      leaseUntil: null, finishedAt: null, failure,
    };
    return { next, result: next };
  });
}

/** The transaction lock is released before any engine/network work begins. */
export function claimInboxTick(runId: string, options: DispatchOptions = {}): Promise<boolean> {
  const now = (options.now ?? new Date()).getTime();
  return changeReceipt(options.key ?? TICK_DISPATCH_KEY, (current) => {
    if (current?.runId !== runId || current.status !== "queued") return { result: false };
    return {
      next: { ...current, status: "running", leaseUntil: now + TICK_WORKER_LEASE_MS },
      result: true,
    };
  });
}

/** A replaced or expired worker cannot overwrite its successor's receipt. */
export function finishInboxTick(
  runId: string, failed: boolean, options: DispatchOptions = {},
): Promise<boolean> {
  const now = (options.now ?? new Date()).getTime();
  return changeReceipt(options.key ?? TICK_DISPATCH_KEY, (current) => {
    if (current?.runId !== runId || current.status !== "running" ||
        (current.leaseUntil ?? 0) <= now) return { result: false };
    return {
      next: {
        ...current, status: failed ? "failed" : "completed", finishedAt: now,
        leaseUntil: null, failure: failed ? "worker_failed" : null,
      },
      result: true,
    };
  });
}
