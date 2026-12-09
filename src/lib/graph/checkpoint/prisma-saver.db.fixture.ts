import "server-only";

import { expect } from "vitest";
import pg from "pg";
import { uuid6, type Checkpoint, type CheckpointMetadata } from "@langchain/langgraph-checkpoint";
import type { RunnableConfig } from "@langchain/core/runnables";
import prisma from "../../db";
import { withOrg } from "../../with-org";
import { graphThreadId } from "../thread-id";

/**
 * FIXTURE HARNESS for `prisma-saver.db.test.ts` — run-scoped ids, checkpoint
 * builders, and the GUC-scoped reader that decides which connection can
 * honestly prove tenant isolation on the checkpoint tables.
 *
 * Split out of the test file for the 600-LOC ceiling, following the repo's
 * `spine-schema.db.fixture.ts` precedent: assertions stay in the test, plumbing
 * lives here.
 */

export const HAS_DB = !!process.env.DATABASE_URL;

export const RUN = `graphr9${Date.now()}${Math.floor(Math.random() * 1e6)}`;
export const ORG_A = `${RUN}a`;
export const ORG_B = `${RUN}b`;

export const GRAPH_KEY = "conformance";
export const GRAPH_VERSION = "1.0.0";

export function threadFor(orgId: string, scopeKey: string, version = GRAPH_VERSION): string {
  return graphThreadId({ graphVersion: version, orgId, graphName: GRAPH_KEY, scopeKey });
}

/** A `RunnableConfig` shaped the way the saver requires: orgId + thread_id. */
export function cfg(
  orgId: string,
  threadId: string,
  extra: Record<string, unknown> = {}
): RunnableConfig {
  return { configurable: { orgId, thread_id: threadId, ...extra } };
}

/**
 * A minimal, VALID v4 checkpoint. `uuid6(-3)` is the library's own id
 * generator: monotonic and lexicographically sortable, which is what makes
 * "newest first" an ORDER BY on the id column rather than on a timestamp.
 */
export function checkpointWith(values: Record<string, unknown>): Checkpoint {
  return {
    v: 4,
    id: uuid6(-3),
    ts: new Date().toISOString(),
    channel_values: values,
    channel_versions: Object.fromEntries(Object.keys(values).map((k) => [k, 1])),
    versions_seen: {},
  };
}

export function metaWith(step: number, extra: Record<string, unknown> = {}): CheckpointMetadata {
  return { source: "loop", step, parents: {}, ...extra } as CheckpointMetadata;
}

export async function seedOrgs(): Promise<void> {
  for (const org of [ORG_A, ORG_B]) {
    await prisma.organization.create({ data: { id: org, name: `Graph R9 ${org}` } });
  }
}

/** Raw row counts for a thread, read through the OWNER connection (seed path). */
export async function countRows(orgId: string, threadId: string) {
  return withOrg(orgId, async (tx) => ({
    checkpoints: await tx.inboxCheckpoint.count({ where: { orgId, threadId } }),
    writes: await tx.inboxCheckpointWrite.count({ where: { orgId, threadId } }),
  }));
}

/**
 * A GUC-scoped reader on a connection that genuinely cannot bypass RLS —
 * verbatim in spirit from `src/lib/inbox/spine-schema.db.fixture.ts`, narrowed
 * to the checkpoint tables.
 *
 * `FORCE ROW LEVEL SECURITY` only subjects the table OWNER and a superuser
 * bypasses RLS unconditionally, so an isolation probe run as owner proves
 * NOTHING — it would pass against a table with no policy at all. Two ways to get
 * an honest connection, in the repo's two-URL convention:
 *   1. `RLS_APP_DATABASE_URL` names a NOBYPASSRLS role (CI bootstraps `rls_app`);
 *   2. `DATABASE_URL` is itself NOBYPASSRLS (a prod-parity local setup).
 * If neither holds there is no honest probe, and the test says so and skips.
 */
export interface CheckpointScopedReader {
  label: string;
  /** Checkpoint ids visible for an EXACT threadId while scoped to `org`. */
  idsForThread(org: string, threadId: string): Promise<string[]>;
  /** Pending-write channels visible for an EXACT threadId while scoped to `org`. */
  writeChannels(org: string, threadId: string): Promise<string[]>;
  close(): Promise<void>;
}

export async function resolveCheckpointReader(): Promise<CheckpointScopedReader | null> {
  const appUrl = process.env.RLS_APP_DATABASE_URL?.replace(
    "sslmode=require",
    "sslmode=verify-full"
  );
  if (appUrl) {
    const client = new pg.Client({ connectionString: appUrl });
    await client.connect();
    const role = await client.query<{ user: string; bypass: boolean; isSuper: boolean }>(
      `SELECT current_user AS "user", rolbypassrls AS "bypass", rolsuper AS "isSuper"
         FROM pg_roles WHERE rolname = current_user`
    );
    const row = role.rows[0];
    // Fail LOUD rather than quietly proving nothing.
    expect(
      row && row.bypass === false && row.isSuper === false,
      `RLS_APP_DATABASE_URL connects as "${row?.user}" (bypassrls=${row?.bypass}, ` +
        `superuser=${row?.isSuper}) — it MUST be a NOBYPASSRLS role or this proof is empty.`
    ).toBe(true);

    /** `withOrg`'s mechanism, verbatim: SET LOCAL inside one transaction. */
    async function scoped<T>(org: string, run: () => Promise<T>): Promise<T> {
      await client.query("BEGIN");
      try {
        await client.query(`SELECT set_config('app.current_org', $1, true)`, [org]);
        const out = await run();
        await client.query("COMMIT");
        return out;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    return {
      label: `rls_app connection (${row?.user})`,
      idsForThread: (org, threadId) =>
        scoped(org, async () => {
          const r = await client.query<{ checkpointId: string }>(
            `SELECT "checkpointId" FROM "InboxCheckpoint" WHERE "threadId" = $1
              ORDER BY "checkpointId" DESC`,
            [threadId]
          );
          return r.rows.map((x) => x.checkpointId);
        }),
      writeChannels: (org, threadId) =>
        scoped(org, async () => {
          const r = await client.query<{ channel: string }>(
            `SELECT channel FROM "InboxCheckpointWrite" WHERE "threadId" = $1 ORDER BY idx`,
            [threadId]
          );
          return r.rows.map((x) => x.channel);
        }),
      close: () => client.end(),
    };
  }

  const rows = await prisma.$queryRaw<{ user: string; bypass: boolean; isSuper: boolean }[]>`
    SELECT current_user AS "user", rolbypassrls AS "bypass", rolsuper AS "isSuper"
      FROM pg_roles WHERE rolname = current_user`;
  const row = rows[0];
  if (!row || row.bypass !== false || row.isSuper !== false) return null;

  return {
    label: `withOrg on DATABASE_URL (${row.user})`,
    idsForThread: async (org, threadId) =>
      (
        await withOrg(org, (tx) =>
          tx.inboxCheckpoint.findMany({
            where: { threadId },
            select: { checkpointId: true },
            orderBy: { checkpointId: "desc" },
          })
        )
      ).map((r) => r.checkpointId),
    writeChannels: async (org, threadId) =>
      (
        await withOrg(org, (tx) =>
          tx.inboxCheckpointWrite.findMany({
            where: { threadId },
            select: { channel: true },
            orderBy: { idx: "asc" },
          })
        )
      ).map((r) => r.channel),
    close: async () => {},
  };
}
