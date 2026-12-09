import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db";
import {
  claimInboxTick, finishInboxTick, requestInboxTick, TICK_WORKER_LEASE_MS,
} from "./tick-dispatch-state";

const url = process.env.CRON_DISPATCH_TEST_DATABASE_URL;
let validatedLocalDatabase = false;
const prefix = `test:tick-dispatch:${randomUUID()}:`;
const NOW = new Date("2026-09-26T16:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const options = (name: string, ms = 0) => ({ key: `${prefix}${name}`, now: at(ms) });

beforeAll(() => {
  if (!url) return;
  if (process.env.DATABASE_URL !== url ||
      !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)) {
    throw new Error("Dispatch concurrency tests require an explicitly selected local database");
  }
  validatedLocalDatabase = true;
});
afterAll(async () => {
  if (validatedLocalDatabase) await prisma.appConfig.deleteMany({ where: { key: { startsWith: prefix } } });
});

describe.skipIf(!url)("PostgreSQL Inbox dispatch fencing", () => {
  it("serializes concurrent acceptance and permits exactly one worker", async () => {
    const receipts = await Promise.all(Array.from({ length: 8 }, () => requestInboxTick(options("race"))));
    expect(new Set(receipts.map((r) => r.runId)).size).toBe(1);
    const claims = await Promise.all(receipts.map((r) => claimInboxTick(r.runId, options("race"))));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await requestInboxTick(options("race", 10_000))).toMatchObject({ status: "running" });
  });

  it("replaces an abandoned callback and fences the old callback", async () => {
    const first = await requestInboxTick(options("abandoned"));
    const retry = await requestInboxTick(options("abandoned", 61_000));
    expect(retry.runId).not.toBe(first.runId);
    expect(retry.failure).toBe("dispatch_abandoned");
    expect(await claimInboxTick(first.runId, options("abandoned", 61_000))).toBe(false);
    expect(await claimInboxTick(retry.runId, options("abandoned", 61_000))).toBe(true);
  });

  it("recovers an expired worker without letting its late finish overwrite the successor", async () => {
    const first = await requestInboxTick(options("expired"));
    expect(await claimInboxTick(first.runId, options("expired"))).toBe(true);
    const elapsed = TICK_WORKER_LEASE_MS + 1;
    const retry = await requestInboxTick(options("expired", elapsed));
    expect(retry.failure).toBe("worker_expired");
    expect(await claimInboxTick(retry.runId, options("expired", elapsed))).toBe(true);
    expect(await finishInboxTick(first.runId, false, options("expired", elapsed))).toBe(false);
    expect(await requestInboxTick(options("expired", elapsed))).toMatchObject({
      runId: retry.runId, status: "running", failure: "worker_expired",
    });
  });

  it("retains failure through acceptance and clears it only after successful completion", async () => {
    const first = await requestInboxTick(options("failed"));
    await claimInboxTick(first.runId, options("failed"));
    await finishInboxTick(first.runId, true, options("failed", 5_000));
    const retry = await requestInboxTick(options("failed", 6_000));
    expect(retry.failure).toBe("worker_failed");
    await claimInboxTick(retry.runId, options("failed", 6_000));
    expect(await finishInboxTick(retry.runId, false, options("failed", 7_000))).toBe(true);
    expect(await requestInboxTick(options("failed", 8_000))).toMatchObject({
      runId: retry.runId, status: "completed", failure: null, finishedAt: at(7_000).getTime(),
    });
  });

  it("deduplicates completed work in the same cadence and accepts the next cadence", async () => {
    const first = await requestInboxTick(options("cadence"));
    await claimInboxTick(first.runId, options("cadence"));
    await finishInboxTick(first.runId, false, options("cadence", 40_000));
    expect((await requestInboxTick(options("cadence", 50_000))).runId).toBe(first.runId);
    const next = await requestInboxTick(options("cadence", 600_000));
    expect(next.runId).not.toBe(first.runId);
    expect(next).toMatchObject({ status: "queued", failure: null });
  });

  it("fails closed on malformed durable state instead of replacing an unknown lease", async () => {
    const key = options("corrupt").key;
    await prisma.appConfig.create({ data: { key, value: "not-json", isSecret: true } });
    await expect(requestInboxTick(options("corrupt"))).rejects.toThrow();
    expect((await prisma.appConfig.findUniqueOrThrow({ where: { key } })).value).toBe("not-json");
  });
});
