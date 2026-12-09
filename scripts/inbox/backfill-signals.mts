/**
 * Reconstruct `InboxSignal`'s dense hourly buckets from the SOURCE tables
 * (`GmailReconIngestion`, `PaymentEvidence`, `AgentRun`, and the command ledger
 * — `AttentionCommandArchive` ∪ `InboxCommand`, which R11 split)
 * for a trailing window — the one-off historical backfill the live
 * window-closer (`@/lib/inbox/signals.ts`) deliberately does NOT attempt
 * (its bootstrap starts the dense window at "now", never retroactively).
 *
 * DRY RUN BY DEFAULT: prints each stream's per-DAY totals (summed over its 24
 * hourly buckets) so an operator can eyeball a known outage before trusting a
 * write. `--write` performs the inserts — one row per (stream, hour)
 * INCLUDING count = 0, on the SAME `orgId_streamKey_bucketStart` unique the
 * live closer upserts on.
 *
 * WRITE SHAPE (MED finding, adversarial review on 1986884c). The first cut of
 * this script wrapped an ENTIRE org's 60-day × 6-stream × 24h backfill — up to
 * 8,640 individual `upsert()` calls — inside ONE `withOrg` interactive
 * transaction. `withOrg`'s ceiling is 15s (`with-org.ts:73-75`); a real deploy
 * run would abort with P2028 before committing a single row. Fixed:
 *  - EVERY write is `createMany({ skipDuplicates: true })`, never `upsert` —
 *    a backfill target is by construction rows that do NOT exist yet (the
 *    live closer's bootstrap never writes into the past — `signals.ts`'s
 *    header). `skipDuplicates` makes a re-run idempotent (a bucket the live
 *    closer or a prior backfill pass already wrote is left untouched, never
 *    silently downgraded — see the `scannedCandidates` note below) without
 *    needing a read-before-write.
 *  - each transaction spans ONE (org, stream, day) — up to 24 rows — never
 *    the whole backfill. Proven on the disposable DB at 60 days × 6 streams
 *    (see the PR description's live measurement).
 *
 * `scannedCandidates` (MED finding, same review). For an `agent_run.<agent>`
 * stream this must be the ALL-AGENT count in that hour, matching
 * `signals.ts`'s live `agentRunCounter` — it is the RLS-zero-rows
 * discriminator ("found nothing for this agent" vs "could not see the table
 * at all"), and writing the per-agent-filtered count here (byte-identical to
 * `observedCount`) would erase that signal for every historically-backfilled
 * hour. A second, unfiltered grouped query supplies it. Because every write
 * is now `createMany` (insert-only, never touching an existing row), an
 * already-live-closed bucket can never have its `scannedCandidates` silently
 * downgraded by a re-run — the earlier `upsert`'s `update:` clause could.
 *
 * NEVER RUN `--write` AGAINST PROD from this session — that execution is
 * queued for the deploy batch, owner-fired. Point it at a disposable Postgres
 * (`DATABASE_URL`) to prove `--write` end-to-end; point it read-only
 * (default, no `--write`) at live Neon (`DOTENV_CONFIG_PATH=.env.local`) to
 * print the real daily series.
 *
 * Usage:
 *   npx tsx --tsconfig scripts/inbox/tsconfig.json scripts/inbox/backfill-signals.mts \
 *     [--days=60] [--org=<orgId>] [--write]
 *
 * EFFICIENCY. The live closer's `SignalCounter`s run one `count()` per hour —
 * correct and simple for closing one or a handful of buckets a call. A 60-day
 * backfill across 6 streams is 8,640 buckets; doing that one row at a time
 * would be thousands of network round trips against Neon. This script instead
 * issues ONE (or two, for an agent-filtered stream) grouped-by-hour SQL query
 * per (org, stream) against the SAME source table/column each stream's
 * `SignalCounter` reads, then fills the full dense hour range from that map
 * (missing hour = 0) — same source of truth, a bulk-appropriate query shape.
 */
import "dotenv/config";

import type { Prisma } from "@prisma/client";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { RECON_AGENT } from "@/lib/recon-agent/constants";
import { VERIFY_AGENT } from "@/lib/verify-agent/constants";
import { AR_AGENT } from "@/lib/ar-agent/dunning-payload";
import { hourFloorUTC, AGENT_RUN_STREAM_KEYS } from "@/lib/inbox/signals";

interface HourGroup {
  bucket: Date;
  n: number;
}

function hourKey(d: Date): string {
  return d.toISOString();
}

/**
 * `table`/`column`/`agent` are NEVER user input — they come only from the
 * fixed internal `SOURCES` list below, so embedding them directly in the SQL
 * text is safe (there is no caller-supplied identifier to inject). `orgId`,
 * `start`, `end` and `agent`'s VALUE are real untrusted-shaped inputs and stay
 * bound `$1..$4` placeholders — `$queryRawUnsafe` is required here because
 * Prisma's tagged `$queryRaw` cannot parameterize a table/column identifier,
 * only a value.
 */
async function groupedCounts(
  tx: Prisma.TransactionClient,
  table: string,
  column: string,
  orgId: string,
  start: Date,
  end: Date,
  agent?: string
): Promise<Map<string, number>> {
  const agentClause = agent ? `AND "agent" = $4` : "";
  const sql = `
    SELECT date_trunc('hour', "${column}") AS bucket, count(*)::int AS n
    FROM ${fromClause(table)}
    WHERE "orgId" = $1 AND "${column}" >= $2 AND "${column}" < $3 ${agentClause}
    GROUP BY 1`;
  const params: unknown[] = agent ? [orgId, start, end, agent] : [orgId, start, end];
  const rows = await tx.$queryRawUnsafe<HourGroup[]>(sql, ...params);
  const map = new Map<string, number>();
  for (const row of rows) map.set(hourKey(new Date(row.bucket)), row.n);
  return map;
}

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function addHours(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 60 * 60 * 1000);
}

/**
 * THE COMMAND LEDGER SPANS THE FLIP (R11).
 *
 * `AttentionCommand` was renamed to `AttentionCommandArchive` and write-revoked;
 * `InboxCommand` is the live ledger. A backfill window can legitimately cover
 * hours on BOTH sides of that cutover, so this source is a UNION rather than a
 * table — reading only the archive would report zero for every hour after the
 * flip, and reading only the live table would report zero for every hour before
 * it. Either way the watcher would learn a baseline from a cliff that never
 * happened, which is worse than having no baseline at all.
 *
 * Both relations carry `orgId` and `createdAt`, which is all `groupedCounts`
 * selects on, so the UNION needs no column mapping.
 */
const COMMAND_LEDGER_TABLE = "__command_ledger_union__";

/** The FROM clause for a stream source: a plain table name is quoted as-is, the
 *  command ledger expands to the union above. Interpolates NO user input —
 *  every value comes from `SOURCES` in this file. */
function fromClause(table: string): string {
  if (table !== COMMAND_LEDGER_TABLE) return `"${table}"`;
  return `(
      SELECT "orgId", "createdAt" FROM "AttentionCommandArchive"
      UNION ALL
      SELECT "orgId", "createdAt" FROM "InboxCommand"
    ) AS command_ledger`;
}

interface StreamSource {
  streamKey: string;
  table: string;
  column: string;
  agent?: string;
}

const SOURCES: StreamSource[] = [
  { streamKey: "gmail_ingest", table: "GmailReconIngestion", column: "createdAt" },
  { streamKey: "evidence_extract", table: "PaymentEvidence", column: "createdAt" },
  { streamKey: AGENT_RUN_STREAM_KEYS[RECON_AGENT], table: "AgentRun", column: "startedAt", agent: RECON_AGENT },
  { streamKey: AGENT_RUN_STREAM_KEYS[VERIFY_AGENT], table: "AgentRun", column: "startedAt", agent: VERIFY_AGENT },
  { streamKey: AGENT_RUN_STREAM_KEYS[AR_AGENT], table: "AgentRun", column: "startedAt", agent: AR_AGENT },
  // R11: the command ledger SPLIT at the flip — see COMMAND_LEDGER_TABLE.
  { streamKey: "command_write", table: COMMAND_LEDGER_TABLE, column: "createdAt" },
];

/** One (org, stream, day) chunk's worth of dense rows, written in its OWN
 *  short transaction — never the whole backfill (see module header). */
async function writeDayChunk(
  orgId: string,
  streamKey: string,
  dayStart: Date,
  dayEnd: Date,
  observed: Map<string, number>,
  scanned: Map<string, number>
): Promise<void> {
  const data: Prisma.InboxSignalCreateManyInput[] = [];
  for (let cursor = new Date(dayStart); cursor.getTime() < dayEnd.getTime(); cursor = addHours(cursor, 1)) {
    const key = hourKey(cursor);
    const n = observed.get(key) ?? 0;
    data.push({
      orgId,
      streamKey,
      bucketStart: cursor,
      observedCount: n,
      observedAmountCents: null,
      scannedCandidates: scanned.get(key) ?? n,
      zeroYieldCount: 0,
    });
  }
  if (data.length === 0) return;
  await withOrg(orgId, (tx) => tx.inboxSignal.createMany({ data, skipDuplicates: true }));
}

async function main() {
  const write = hasFlag("write");
  const days = Number(arg("days", "60"));
  const orgFilter = arg("org", "");
  const now = new Date();
  const end = hourFloorUTC(now); // exclusive — the in-progress hour is never backfilled.
  const start = addHours(end, -days * 24);

  const orgs = orgFilter
    ? [{ id: orgFilter }]
    : await prisma.organization.findMany({ select: { id: true }, orderBy: { id: "asc" } });

  console.log(
    `inbox-signals backfill: ${write ? "WRITE" : "DRY RUN"}, days=${days}, ` +
      `window=[${start.toISOString()}, ${end.toISOString()}), orgs=${orgs.length}`
  );

  for (const org of orgs) {
    for (const source of SOURCES) {
      // Reads only — their own short transaction, never nested inside the
      // (potentially many) write transactions below.
      const [counts, scannedCounts] = await withOrg(org.id, async (tx) => {
        const observed = await groupedCounts(tx, source.table, source.column, org.id, start, end, source.agent);
        // ALL-agent count, unfiltered — the RLS-zero-rows discriminator this
        // stream's live counter also writes (`signals.ts`'s `agentRunCounter`).
        // Only meaningful (and only queried) for an agent-filtered source;
        // for the other four streams `scannedCandidates` === `observedCount`,
        // exactly as `signals.ts`'s `equalCandidates` encodes.
        const scanned = source.agent
          ? await groupedCounts(tx, source.table, source.column, org.id, start, end)
          : observed;
        return [observed, scanned] as const;
      });

      const dayTotals = new Map<string, number>();
      for (let cursor = new Date(start); cursor.getTime() < end.getTime(); cursor = addHours(cursor, 1)) {
        const n = counts.get(hourKey(cursor)) ?? 0;
        const dayKey = cursor.toISOString().slice(0, 10);
        dayTotals.set(dayKey, (dayTotals.get(dayKey) ?? 0) + n);
      }

      if (write) {
        for (let dayStart = new Date(start); dayStart.getTime() < end.getTime(); dayStart = addHours(dayStart, 24)) {
          const dayEnd = new Date(Math.min(addHours(dayStart, 24).getTime(), end.getTime()));
          await writeDayChunk(org.id, source.streamKey, dayStart, dayEnd, counts, scannedCounts);
        }
      }

      console.log(`  ${org.id} ${source.streamKey}`);
      for (const [day, total] of [...dayTotals.entries()].sort()) {
        console.log(`    ${day}: ${total}${total === 0 ? "  <-- ZERO DAY" : ""}`);
      }
    }
  }

  console.log(write ? "backfill: wrote dense hourly buckets." : "backfill: dry run only, nothing written.");
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
