/**
 * `InboxSignal` — the observation ledger (R3, `docs/INBOX_CONTRACT.md` §8).
 *
 * WINDOW-CLOSING, NOT TICK-COUNTING. `closeSignalWindows` never asks "what
 * happened in the last N minutes" — it asks "which hour buckets between this
 * stream's last closed bucket and now−1h are still unclosed", closes every one
 * of them, and writes a row per bucket INCLUDING `observedCount = 0`. You
 * cannot index the absence of rows; you can index the presence of a zero. The
 * 2026-08-11 intake outage was invisible precisely because "nothing arrived"
 * wrote nothing. A missed run therefore costs detection LATENCY, never
 * correctness: the next run closes the whole backlog and every zero-bucket in
 * it is still alarmable days later.
 *
 * STREAM REGISTRY. Each stream owns one `SignalCounter` — a pure(ish) reader
 * against a single source table, scoped to `[bucketStart, bucketEnd)`:
 *
 *   gmail_ingest      GmailReconIngestion.createdAt
 *   evidence_extract  PaymentEvidence.createdAt
 *   agent_run.<agent> AgentRun.startedAt, filtered to one rostered agent
 *   command_write     InboxCommand.createdAt — THE LIVE COMMAND LEDGER as of
 *                      R11. It was `AttentionCommand.createdAt` until the flip;
 *                      the swap really did cost exactly one function body, and
 *                      no stream key, caller, baseline or stored bucket moved
 *                      (`docs/INBOX_CONTRACT.md` D9).
 *
 * `scannedCandidates` vs `observedCount` (RLS zero-rows F4 defense, C-16/C-26
 * in spirit): for the three unfiltered table-count streams the two are equal
 * — the WHERE clause names nothing beyond org+time, so every row scanned is a
 * row counted, and there is nothing to distinguish. For `agent_run.<agent>`
 * they diverge on purpose: `scannedCandidates` is every `AgentRun` row this
 * org wrote in the bucket for ANY agent, `observedCount` is the subset for
 * THIS agent. A bucket with `scannedCandidates > 0 && observedCount === 0`
 * means "the table is visible and other agents ran; this one legitimately did
 * not" — a real zero. A bucket with `scannedCandidates === 0` for every stream
 * in an org that has other tenants' rows is the shape an RLS regression would
 * take: the read executed, and it saw nothing at all, not even a neighbour.
 *
 * `observedAmountCents` STAYS NULL for every stream registered here today —
 * none of gmail_ingest/evidence_extract/agent_run/command_write name a dollar
 * figure that means "money observed in this bucket" (evidence extraction can
 * carry NULL amounts, `PaymentEvidence.amountCents` — C-5: never fold that
 * into a fabricated 0 or double-count it as this bucket's total). A future
 * money-bearing stream sets it; this file must never write `0` for "no amount
 * is meaningful here".
 *
 * `zeroYieldCount` — "candidates scanned but yielded nothing", wired for
 * `gmail_ingest` ONLY (adversarial review on 1986884c, LOW finding).
 * `GmailReconIngestion.status = 'Skipped'` is EXACTLY that concept for this
 * stream: a message was scanned and classified as noise, yielding no
 * evidence. It stays a hardcoded 0 for the other five streams on purpose,
 * not by omission: `evidence_extract` counts `PaymentEvidence` rows that,
 * by construction, already exist (there is no upstream "scanned, rejected"
 * state visible on that table — a rejected candidate never becomes a row);
 * `agent_run.<agent>` already has its own scan/yield discriminator in
 * `scannedCandidates` (§ above); `command_write` is a flat ledger count with
 * no candidate-rejection concept. Reserved for those, not forgotten.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { AR_AGENT } from "@/lib/ar-agent/dunning-payload";
import { RECON_AGENT } from "@/lib/recon-agent/constants";
import { VERIFY_AGENT } from "@/lib/verify-agent/constants";
import { withOrg } from "@/lib/with-org";

/** The tx surface every counter + the closer need. Narrowed like `HealthTx`
 *  (`needs-attention/health.ts`) so a fixture double only has to implement
 *  what this file actually touches. */
export type SignalTx = Pick<
  Prisma.TransactionClient,
  "gmailReconIngestion" | "paymentEvidence" | "agentRun" | "inboxCommand" | "inboxSignal"
>;

export interface SignalObservation {
  count: number;
  scannedCandidates: number;
  amountCents: number | null;
  /** "Scanned but yielded nothing" — see the module header. 0 unless a
   *  stream's counter wires something real (today: `gmail_ingest` only). */
  zeroYieldCount: number;
}

export type SignalCounter = (
  tx: SignalTx,
  orgId: string,
  bucketStart: Date,
  bucketEnd: Date
) => Promise<SignalObservation>;

export interface SignalStream {
  streamKey: string;
  counter: SignalCounter;
}

function equalCandidates(count: number): SignalObservation {
  return { count, scannedCandidates: count, amountCents: null, zeroYieldCount: 0 };
}

async function gmailIngestCounter(tx: SignalTx, orgId: string, start: Date, end: Date) {
  const [count, skipped] = await Promise.all([
    tx.gmailReconIngestion.count({ where: { orgId, createdAt: { gte: start, lt: end } } }),
    tx.gmailReconIngestion.count({
      where: { orgId, createdAt: { gte: start, lt: end }, status: "Skipped" },
    }),
  ]);
  return { count, scannedCandidates: count, amountCents: null, zeroYieldCount: skipped };
}

async function evidenceExtractCounter(tx: SignalTx, orgId: string, start: Date, end: Date) {
  const count = await tx.paymentEvidence.count({
    where: { orgId, createdAt: { gte: start, lt: end } },
  });
  return equalCandidates(count);
}

/** One counter per rostered agent, closed over its own identity constant —
 *  never a hand-typed literal (the same discipline `INBOX_KNOWN_AGENTS`
 *  documents: `AgentRun.agent` is an untrusted `String` column, so a respelled
 *  literal here could silently stop matching what the agent itself writes). */
function agentRunCounter(agent: string): SignalCounter {
  return async (tx: SignalTx, orgId: string, start: Date, end: Date) => {
    const [forAgent, allAgents] = await Promise.all([
      tx.agentRun.count({ where: { orgId, agent, startedAt: { gte: start, lt: end } } }),
      tx.agentRun.count({ where: { orgId, startedAt: { gte: start, lt: end } } }),
    ]);
    return { count: forAgent, scannedCandidates: allAgents, amountCents: null, zeroYieldCount: 0 };
  };
}

/**
 * THE SWAP POINT, SWAPPED (R11). `InboxCommand` is the live command ledger; the
 * legacy `AttentionCommand` was renamed to `AttentionCommandArchive` and had its
 * writes REVOKED in the same release, so counting it would now report a
 * truthful-looking flat zero forever — a drought alarm that can never fire, on
 * the one stream whose entire job is to notice that decisions stopped being
 * made.
 *
 * THE STREAM KEY IS DELIBERATELY UNCHANGED. `InboxBaseline` holds trailing
 * 14-day same-weekday medians keyed by `streamKey`, and below its `sampleDays`
 * floor the watcher REFUSES to alarm (contract §8). Renaming the key would have
 * orphaned that history and blinded this stream for two weeks — across the exact
 * release most likely to break it.
 */
async function commandWriteCounter(tx: SignalTx, orgId: string, start: Date, end: Date) {
  const count = await tx.inboxCommand.count({
    where: { orgId, createdAt: { gte: start, lt: end } },
  });
  return equalCandidates(count);
}

export const INBOX_SIGNAL_STREAMS: readonly SignalStream[] = [
  { streamKey: "gmail_ingest", counter: gmailIngestCounter },
  { streamKey: "evidence_extract", counter: evidenceExtractCounter },
  { streamKey: `agent_run.${RECON_AGENT}`, counter: agentRunCounter(RECON_AGENT) },
  { streamKey: `agent_run.${VERIFY_AGENT}`, counter: agentRunCounter(VERIFY_AGENT) },
  { streamKey: `agent_run.${AR_AGENT}`, counter: agentRunCounter(AR_AGENT) },
  { streamKey: "command_write", counter: commandWriteCounter },
];

/** `agent_run.<agent>` stream keys, exposed so `pipeline-alarms.ts` can map a
 *  rostered agent straight to the stream that observes it without restating
 *  the `agent_run.` prefix in a second place. */
export const AGENT_RUN_STREAM_KEYS: Readonly<Record<string, string>> = {
  [RECON_AGENT]: `agent_run.${RECON_AGENT}`,
  [VERIFY_AGENT]: `agent_run.${VERIFY_AGENT}`,
  [AR_AGENT]: `agent_run.${AR_AGENT}`,
};

/** Hour-truncate to UTC, matching `InboxSignal.bucketStart`'s documented
 *  "Hour-truncated UTC" contract. Not `date-utils.ts`: that module owns
 *  DAY-granularity math (`dayNumberUTC`/`startOfDayUTC`); an hour bucket is a
 *  different unit, not a re-implementation of an existing one. */
export function hourFloorUTC(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()));
}

function addHours(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 60 * 60 * 1000);
}

/** Per-stream cap on how many buckets ONE `closeSignalWindows` call closes.
 *  A COUNT cap alone is not a time budget (MED finding, adversarial review on
 *  1986884c): 200 buckets is cheap for a `count()` against an indexed column,
 *  but has no relationship to wall-clock time, and `withOrg`'s ceiling
 *  (15s/5s maxWait — `with-org.ts:73-75`) is a TIME limit. This constant stays
 *  as a hard backstop (nothing runs unbounded even under a clock that never
 *  advances), but `CLOSE_SIGNAL_WINDOWS_BUDGET_MS` below is the real guard. */
export const MAX_BUCKETS_PER_STREAM_PER_CLOSE = 200;

/**
 * WALL-CLOCK budget for one `closeSignalWindowsInTx` call, shared across
 * EVERY registered stream (not per-stream — they run inside the same
 * transaction). `runInboxSignalWatch` (`pipeline-alarms.ts`) composes
 * close → recompute baselines → evaluate alarms inside ONE `withOrg` 15s
 * transaction; 8s leaves real headroom for the two steps that run after
 * this one in that same transaction, rather than spending the whole ceiling
 * here and leaving nothing for baseline/alarm work to abort into a P2028
 * instead of a clean, reported truncation.
 */
export const CLOSE_SIGNAL_WINDOWS_BUDGET_MS = 8_000;

export interface ClosedBucketObservation {
  streamKey: string;
  bucketStart: Date;
  observedCount: number;
  observedAmountCents: number | null;
}

export interface StreamCloseResult {
  streamKey: string;
  bucketsClosed: number;
  /** True when the backlog exceeded `MAX_BUCKETS_PER_STREAM_PER_CLOSE` and
   *  buckets remain for a later call — latency, not data loss (see header). */
  truncated: boolean;
}

export interface CloseSignalWindowsResult {
  orgId: string;
  streams: StreamCloseResult[];
  closed: ClosedBucketObservation[];
}

/**
 * Close every unclosed hour bucket for one stream, `[cursor, latestClosable]`
 * inclusive, INCLUDING zero buckets. `latestClosable` is the most recently
 * FULLY ELAPSED hour — the bucket containing `now` is still accumulating
 * events and must never be closed early (a partial count would be a lie
 * dressed as a measurement).
 *
 * BOOTSTRAP (no prior `InboxSignal` row for this stream): starts the dense
 * window at `latestClosable` itself, i.e. closes exactly one bucket rather
 * than retroactively claiming to have observed absence for a stream's entire
 * lifetime. Reconstructing real HISTORY is `scripts/inbox/backfill-signals.mts`'s
 * job, run once and deliberately; the live closer only ever grows the dense
 * window forward from the moment it starts watching.
 */
async function closeStream(
  tx: SignalTx,
  orgId: string,
  stream: SignalStream,
  latestClosable: Date,
  maxBuckets: number,
  clock: () => number,
  deadlineAt: number
): Promise<{ result: StreamCloseResult; closed: ClosedBucketObservation[] }> {
  const last = await tx.inboxSignal.findFirst({
    where: { orgId, streamKey: stream.streamKey },
    orderBy: { bucketStart: "desc" },
    select: { bucketStart: true },
  });
  let cursor = last ? addHours(last.bucketStart, 1) : latestClosable;

  const closed: ClosedBucketObservation[] = [];
  let truncated = false;
  while (cursor.getTime() <= latestClosable.getTime()) {
    // BOTH guards, checked every iteration: the count cap is a backstop, the
    // wall-clock deadline is the real one (see `CLOSE_SIGNAL_WINDOWS_BUDGET_MS`'s
    // doc — a count alone has no relationship to `withOrg`'s TIME ceiling).
    if (closed.length >= maxBuckets || clock() >= deadlineAt) {
      truncated = true;
      break;
    }
    const bucketEnd = addHours(cursor, 1);
    const obs = await stream.counter(tx, orgId, cursor, bucketEnd);
    await tx.inboxSignal.upsert({
      where: { orgId_streamKey_bucketStart: { orgId, streamKey: stream.streamKey, bucketStart: cursor } },
      create: {
        orgId,
        streamKey: stream.streamKey,
        bucketStart: cursor,
        observedCount: obs.count,
        observedAmountCents: obs.amountCents,
        scannedCandidates: obs.scannedCandidates,
        zeroYieldCount: obs.zeroYieldCount,
      },
      update: {
        observedCount: obs.count,
        observedAmountCents: obs.amountCents,
        scannedCandidates: obs.scannedCandidates,
        zeroYieldCount: obs.zeroYieldCount,
      },
    });
    closed.push({
      streamKey: stream.streamKey,
      bucketStart: cursor,
      observedCount: obs.count,
      observedAmountCents: obs.amountCents,
    });
    cursor = addHours(cursor, 1);
  }

  return {
    result: { streamKey: stream.streamKey, bucketsClosed: closed.length, truncated },
    closed,
  };
}

/**
 * Close every registered stream's unclosed windows for one org, inside the
 * CALLER's transaction (so a caller composing close→baseline→alarm gets one
 * atomic step — `pipeline-alarms.ts`'s `runInboxSignalWatch`).
 */
export interface CloseSignalWindowsOptions {
  maxBucketsPerStream?: number;
  streams?: readonly SignalStream[];
  /** Wall-clock budget for the WHOLE call (shared across every stream — they
   *  run inside the same transaction), not per-stream. Defaults to
   *  `CLOSE_SIGNAL_WINDOWS_BUDGET_MS`. */
  budgetMs?: number;
  /** Millisecond clock, injected so a fake-clock test can prove the deadline
   *  is actually enforced rather than asserting a real 8s sleep. */
  clock?: () => number;
}

export async function closeSignalWindowsInTx(
  tx: SignalTx,
  orgId: string,
  now: Date,
  options: CloseSignalWindowsOptions = {}
): Promise<CloseSignalWindowsResult> {
  const streams = options.streams ?? INBOX_SIGNAL_STREAMS;
  const maxBuckets = options.maxBucketsPerStream ?? MAX_BUCKETS_PER_STREAM_PER_CLOSE;
  const clock = options.clock ?? Date.now;
  const budgetMs = options.budgetMs ?? CLOSE_SIGNAL_WINDOWS_BUDGET_MS;
  // ONE deadline, shared across every stream in this call — the budget is
  // for the whole transaction's close phase, not a per-stream allotment.
  const deadlineAt = clock() + budgetMs;
  // The most recent FULLY ELAPSED hour: hourFloor(now) is the bucket now sits
  // IN (still accumulating), so the latest closable bucket starts one hour
  // before it.
  const latestClosable = addHours(hourFloorUTC(now), -1);

  const streamResults: StreamCloseResult[] = [];
  const allClosed: ClosedBucketObservation[] = [];
  for (const stream of streams) {
    if (clock() >= deadlineAt) {
      // Budget already spent by an earlier stream this call — this stream
      // never starts. Reported the same way a mid-stream truncation is
      // (`truncated: true`, 0 buckets closed): latency, never correctness,
      // and the next call resumes it from its own unmoved cursor.
      streamResults.push({ streamKey: stream.streamKey, bucketsClosed: 0, truncated: true });
      continue;
    }
    const { result, closed } = await closeStream(tx, orgId, stream, latestClosable, maxBuckets, clock, deadlineAt);
    streamResults.push(result);
    allClosed.push(...closed);
  }
  return { orgId, streams: streamResults, closed: allClosed };
}

/** Public entry: one org, its own `withOrg` transaction. */
export async function closeSignalWindows(
  orgId: string,
  now: Date,
  options: CloseSignalWindowsOptions = {}
): Promise<CloseSignalWindowsResult> {
  return withOrg(orgId, (tx) => closeSignalWindowsInTx(tx, orgId, now, options));
}
