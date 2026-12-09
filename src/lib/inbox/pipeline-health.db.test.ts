import { describe, it, expect, beforeAll, afterAll } from "vitest";
import prisma from "../db";
import { PIPELINE_MAX_LAG_HOURS, SIGNAL_BUCKET_MS, readPipelineHealth } from "./pipeline-health";
import { HAS_DB, createOrg, dropOrg } from "./pricing.db.fixture";

/**
 * THE DEAD-MAN'S OWN VERDICT, against real rows.
 *
 * This is a database test rather than a unit test on purpose: the whole claim is
 * about which `InboxSignal` row Postgres hands back for "the newest window that
 * has already CLOSED", and there is no `closedAt` column — the predicate derives
 * it from `bucketStart + 1h` (see `pipeline-health.ts`'s stated deviation). A
 * mocked reader would be testing the mock's idea of that predicate.
 *
 * The `unknown` case is the one that matters most today: nothing writes
 * `InboxSignal` yet, so `unknown` is what every real tenant gets, and it MUST
 * block rather than read as healthy.
 */

const RUN = `inboxr4hl_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}o`;
const NOW = new Date("2026-08-18T12:00:00.000Z");

/** An hour-truncated bucket START whose window closed `hours` ago. */
function bucketClosedHoursAgo(hours: number): Date {
  return new Date(NOW.getTime() - hours * SIGNAL_BUCKET_MS - SIGNAL_BUCKET_MS);
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await createOrg(ORG, `Inbox R4 health ${ORG}`);
});

afterAll(async () => {
  if (!HAS_DB) return;
  await dropOrg(ORG);
});

async function writeBucket(streamKey: string, bucketStart: Date, observedCount: number) {
  await prisma.inboxSignal.create({
    data: { orgId: ORG, streamKey, bucketStart, observedCount },
  });
}

describe.skipIf(!HAS_DB)("readPipelineHealth", () => {
  it("reports `unknown` — and therefore BLOCKS — when no window has ever closed", async () => {
    const health = await readPipelineHealth(ORG, NOW);
    expect(health.status).toBe("unknown");
    expect(health.lastClosedAt).toBeNull();
    expect(health.lagHours).toBeNull();
    expect(health.maxLagHours).toBe(PIPELINE_MAX_LAG_HOURS);
  });

  it("ignores the CURRENT, still-filling hour — an open window is not an observation", async () => {
    // bucketStart = the hour that contains NOW: its window has NOT elapsed.
    await writeBucket("gmail-ingest", new Date("2026-08-18T11:30:00.000Z"), 3);
    const health = await readPipelineHealth(ORG, NOW);
    expect(health.status).toBe("unknown");
  });

  it("reports `ok` from a recently closed window, counting a ZERO bucket as a measurement", async () => {
    // observedCount 0 is the dense zero bucket (§8): "we looked and nothing
    // arrived" is evidence the pipeline RAN, which is exactly what this asks.
    await writeBucket("evidence-parsed", bucketClosedHoursAgo(2), 0);
    const health = await readPipelineHealth(ORG, NOW);
    expect(health.status).toBe("ok");
    expect(health.lagHours).toBe(2);
  });

  it("goes `stale` once the newest closed window is past the ceiling", async () => {
    await dropOrg(ORG);
    await createOrg(ORG, `Inbox R4 health ${ORG}`);
    await writeBucket("ar-findings", bucketClosedHoursAgo(PIPELINE_MAX_LAG_HOURS + 3), 12);
    const health = await readPipelineHealth(ORG, NOW);
    expect(health.status).toBe("stale");
    expect(health.lagHours).toBe(PIPELINE_MAX_LAG_HOURS + 3);
  });

  it("takes the NEWEST closed window across ALL streams, not one stream's", async () => {
    // A single healthy stream is enough to say the pipeline as a whole ran; the
    // per-stream drought question belongs to the watcher (§8), not here.
    await writeBucket("verify-findings", bucketClosedHoursAgo(1), 5);
    const health = await readPipelineHealth(ORG, NOW);
    expect(health.status).toBe("ok");
    expect(health.lagHours).toBe(1);
  });
});
