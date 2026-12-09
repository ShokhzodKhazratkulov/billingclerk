import "server-only";

import prisma from "../../db";
import { withOrg } from "../../with-org";
import { decideThreadId } from "./graph-ids";

/**
 * FIXTURE HARNESS for the R10 graph suites — run-scoped ids, org/item seeding,
 * and the checkpoint readers. Assertions live in the test files; plumbing lives
 * here (the `spine-schema.db.fixture.ts` / `prisma-saver.db.fixture.ts`
 * precedent, and the 600-LOC ceiling).
 *
 * FIXTURE DISCIPLINE: nothing is deleted on teardown, every id is run-scoped so
 * a crashed run cannot collide with the next, and every statement is tenant
 * scoped through `withOrg` (a bare query sees zero rows under RLS — C-1).
 */

export const HAS_DB = !!process.env.DATABASE_URL;

/** `withOrg` validates the org charset, so the run token stays alphanumeric. */
export const RUN = `graphr10${process.pid}${Date.now().toString(36)}`;
export const ORG_A = `${RUN}a`;
export const ORG_B = `${RUN}b`;

let seq = 0;
export const nextId = (prefix: string) => `${prefix}${RUN}${++seq}`;

export async function seedOrgs(): Promise<void> {
  for (const org of [ORG_A, ORG_B]) {
    await prisma.organization.create({ data: { id: org, name: `Graph R10 ${org}` } });
  }
}

export async function closeFixture(): Promise<void> {
  await prisma.$disconnect();
}

/** An `AgentRun` row shaped the way the tick opens one, so a graph has something
 *  real to stamp its thread id onto. */
export async function seedAgentRun(orgId: string, graphKey: string, now: Date): Promise<string> {
  const row = await withOrg(orgId, (tx) =>
    tx.agentRun.create({
      data: {
        orgId,
        agent: graphKey,
        trigger: "cron",
        status: "Running",
        startedAt: now,
        heartbeatAt: now,
        graphKey,
      },
      select: { id: true },
    })
  );
  return row.id;
}

export function agentRunRow(orgId: string, id: string) {
  return withOrg(orgId, (tx) => tx.agentRun.findFirstOrThrow({ where: { orgId, id } }));
}

export interface SeedItemOptions {
  readonly state?: string;
  readonly proposedActionKey?: string | null;
  readonly entityId?: string;
}

/** A minimal, VALID `InboxItem` whose `threadId` is minted by the R10 builder. */
export async function seedItem(orgId: string, options: SeedItemOptions = {}): Promise<string> {
  const id = nextId("item");
  await withOrg(orgId, (tx) =>
    tx.inboxItem.create({
      data: {
        id,
        orgId,
        threadId: decideThreadId(orgId, id),
        graphKey: "decide",
        graphVersion: "1.0.0",
        sourceType: "payment-evidence",
        sourceId: `${id}_src`,
        sourceAgent: "recon",
        sourceChannel: "agent",
        kind: "recon_unmatched",
        reasonCode: "unmatched_payment",
        entityType: "PaymentEvidence",
        entityId: options.entityId ?? `${id}_entity`,
        proposedBy: "rule",
        proposedActionKey: options.proposedActionKey ?? null,
        priorityRank: 100,
        priorityAt: new Date(),
        sourceFingerprint: `v1:${"a".repeat(64)}`,
        state: options.state ?? "Open",
      },
    })
  );
  return id;
}

export function itemRow(orgId: string, id: string) {
  return withOrg(orgId, (tx) => tx.inboxItem.findFirstOrThrow({ where: { orgId, id } }));
}

export function resolveItem(orgId: string, id: string, now: Date) {
  return withOrg(orgId, (tx) =>
    tx.inboxItem.updateMany({
      where: { orgId, id },
      data: { state: "Resolved", resolvedAt: now, observedAt: now },
    })
  );
}

/** Checkpoint + pending-write counts for one thread. */
export function threadRowCounts(orgId: string, threadId: string) {
  return withOrg(orgId, async (tx) => ({
    checkpoints: await tx.inboxCheckpoint.count({ where: { orgId, threadId } }),
    writes: await tx.inboxCheckpointWrite.count({ where: { orgId, threadId } }),
  }));
}

/** Seed a checkpoint row DIRECTLY, standing in for one a differently-versioned
 *  graph wrote before a redeploy. Deliberately not written through the saver:
 *  the saver is PINNED to one version and would refuse to write it, which is
 *  exactly the situation the drain exists to clean up after. */
export async function seedRawCheckpoint(input: {
  orgId: string;
  threadId: string;
  graphKey: string;
  graphVersion: string;
}): Promise<void> {
  await withOrg(input.orgId, async (tx) => {
    await tx.inboxCheckpoint.create({
      data: {
        orgId: input.orgId,
        threadId: input.threadId,
        checkpointNs: "",
        checkpointId: nextId("cp"),
        graphKey: input.graphKey,
        graphVersion: input.graphVersion,
        serdeType: "json",
        checkpointBytes: new Uint8Array([1, 2, 3]),
        metadataBytes: new Uint8Array([4, 5, 6]),
      },
    });
  });
}

export function auditActionsFor(orgId: string, entityId: string) {
  return withOrg(orgId, async (tx) =>
    (
      await tx.auditLog.findMany({
        where: { orgId, entityId },
        select: { action: true },
        orderBy: { createdAt: "asc" },
      })
    ).map((r) => r.action)
  );
}

/** A promise that resolves the moment a fake engine STARTS, so a test can prove
 *  the first node completed without racing a wall-clock timer. */
export function entryLatch(): { entered: Promise<void>; enter: () => void } {
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  return { entered, enter };
}
