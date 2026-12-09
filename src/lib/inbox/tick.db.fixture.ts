import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import prisma from "../db";
import { withOrg } from "../with-org";
import type { InboxRunnerMap, InboxRunnerResult } from "./tick-runners";

/**
 * FIXTURE HARNESS for the tick's DB-backed suites (`tick.db.test.ts` and
 * `tick-fairness.db.test.ts`) — run-scoped ids, schedule seeding/reading, the
 * `AgentRun` projection, and the cursor helpers.
 *
 * Split out of the test files for the 600-LOC ceiling (`scripts/check-loc.mjs`),
 * following the repo's existing `spine-schema.db.fixture.ts` /
 * `execute-command.db.fixture.ts` precedent: the assertions stay in the tests,
 * the plumbing lives here.
 *
 * FIXTURE DISCIPLINE: run-scoped org ids, nothing global is deleted, and every
 * assertion in the suites is scoped to that run's own orgs, so a crashed run
 * can never collide with the next one.
 */

export const HAS_DB = !!process.env.DATABASE_URL;

/** Unique per PROCESS, so the two suites that import this file cannot collide
 *  with each other or with a previous run left in the database. */
export const RUN = `inboxr5_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

/** A fresh tenant for one test. Callers pick suffixes whose sort order matters
 *  for the keyset-walk suites — see `tick-fairness.db.test.ts`. */
export async function newOrg(suffix: string): Promise<string> {
  const id = `${RUN}${suffix}`;
  await prisma.organization.create({ data: { id, name: `Inbox R5 ${suffix}` } });
  return id;
}

/** A fixed millisecond clock: elapsed time is always 0, so the deadline branch
 *  never fires by accident and a budget assertion is about the TIMEBOX only. */
export const frozenClock = () => 1_000_000;

/** A runner map whose two scheduled graphs share one behaviour. */
export function runners(
  fn: (graphKey: string) => Promise<InboxRunnerResult>
): InboxRunnerMap {
  return {
    "recon-sweep": (ctx) => fn(ctx.graphKey),
    "verify-sweep": (ctx) => fn(ctx.graphKey),
  };
}

export interface SeedScheduleOverrides {
  nextRunAt?: Date;
  enabled?: boolean;
  cadenceMinutes?: number;
  leaseUntil?: Date | null;
}

export async function seedSchedule(
  orgId: string,
  graphKey: string,
  over: SeedScheduleOverrides
) {
  return withOrg(orgId, (tx) =>
    tx.graphSchedule.create({
      data: {
        orgId,
        graphKey,
        cadenceMinutes: over.cadenceMinutes ?? 60,
        enabled: over.enabled ?? true,
        nextRunAt: over.nextRunAt ?? new Date(0),
        leaseUntil: over.leaseUntil ?? null,
      },
      select: { id: true },
    })
  );
}

export async function readSchedule(orgId: string, id: string) {
  const row = await withOrg(orgId, (tx) =>
    tx.graphSchedule.findUnique({
      where: { id },
      select: {
        nextRunAt: true,
        leaseUntil: true,
        leaseOwner: true,
        consecutiveFailures: true,
        lastRunAt: true,
        lastRunId: true,
      },
    })
  );
  if (!row) throw new Error(`schedule ${id} vanished`);
  return row;
}

export async function setCursor(key: string, value: string): Promise<void> {
  await prisma.appConfig.upsert({
    where: { key },
    update: { value, isSecret: true },
    create: { key, value, isSecret: true },
  });
}

export async function readCursorValue(key: string): Promise<string | undefined> {
  return (await prisma.appConfig.findUnique({ where: { key } }))?.value;
}

export async function deleteCursors(keys: string[]): Promise<void> {
  await prisma.appConfig.deleteMany({ where: { key: { in: keys } } });
}

/**
 * Run `fn` with `HEALTHCHECK_TICK_URL` pointed at a REAL local HTTP server, and
 * return the paths it received.
 *
 * A real socket, not a fetch mock: the dead-man is the last line of defence for
 * "the driver has stopped existing", and the thing worth proving is that the
 * process actually emits an HTTP request — which a stubbed `fetch` asserts about
 * itself rather than about the code. Port 0 lets the OS pick, so parallel test
 * files cannot collide.
 */
export async function withLocalPingServer<T>(
  fn: () => Promise<T>
): Promise<{ result: T; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    res.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const prior = process.env.HEALTHCHECK_TICK_URL;
  process.env.HEALTHCHECK_TICK_URL = `http://127.0.0.1:${port}/tick-ping`;
  try {
    const result = await fn();
    return { result, hits };
  } finally {
    if (prior === undefined) delete process.env.HEALTHCHECK_TICK_URL;
    else process.env.HEALTHCHECK_TICK_URL = prior;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Every `AgentRun` row for one tenant, oldest first, projected to the columns
 *  the tick is responsible for writing. */
export async function agentRunsFor(orgId: string) {
  return withOrg(orgId, (tx) =>
    tx.agentRun.findMany({
      where: { orgId },
      select: {
        id: true,
        agent: true,
        graphKey: true,
        status: true,
        errorCode: true,
        itemsTouched: true,
        budgetExhausted: true,
      },
      orderBy: { startedAt: "asc" },
    })
  );
}
