import { expect } from "vitest";
import pg from "pg";
import { resolve } from "node:path";
import prisma from "../db";
import { withOrg } from "../with-org";

/**
 * FIXTURE HARNESS for `spine-schema.db.test.ts` — run-scoped ids, the InboxItem
 * column set, the P2002 assertion, and the GUC-scoped reader that decides which
 * connection can honestly prove tenant isolation.
 *
 * Split out of the test file for the 600-LOC ceiling (`scripts/check-loc.mjs`),
 * following the repo's existing `execute-command.db.fixture.ts` precedent: the
 * assertions stay in the test, the plumbing lives here.
 */

export const HAS_DB = !!process.env.DATABASE_URL;

export const MIGRATION_SQL_PATH = resolve(
  process.cwd(),
  "prisma/migrations/20260818230000_inbox_spine/migration.sql"
);

export const RUN = `inboxr2_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
export const ORG_A = `${RUN}a`;
export const ORG_B = `${RUN}b`;

/** Minimal NOT-NULL column set for an InboxItem, with everything else defaulted. */
export function itemFields(orgId: string, id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    orgId,
    threadId: `v1:${orgId}:item:${id}`,
    graphKey: "itemGraph",
    graphVersion: "0.0.0-inert",
    sourceType: "payment-evidence",
    sourceId: `${id}_src`,
    sourceAgent: "recon",
    sourceChannel: "agent",
    kind: "recon_unmatched",
    reasonCode: "unmatched_payment",
    entityType: "PaymentEvidence",
    entityId: `${id}_entity`,
    proposedBy: "rule",
    priorityRank: 100,
    priorityAt: new Date(),
    sourceFingerprint: "v1:fixture",
    ...over,
  };
}

export type CreateArgs = ReturnType<typeof itemFields>;

export async function createItem(orgId: string, args: CreateArgs) {
  return withOrg(orgId, (tx) => tx.inboxItem.create({ data: args }));
}

/** Asserts the create fails with Prisma's unique-violation code. */
export async function expectP2002(orgId: string, args: CreateArgs, indexHint: string) {
  let code: string | undefined;
  let meta: unknown;
  try {
    await createItem(orgId, args);
  } catch (err) {
    code = (err as { code?: string }).code;
    meta = (err as { meta?: unknown }).meta;
  }
  expect(
    code,
    `expected P2002 from ${indexHint}; got ${String(code)} ${JSON.stringify(meta)}`
  ).toBe("P2002");
}

/**
 * A GUC-scoped reader on a connection that genuinely cannot bypass RLS.
 *
 * TWO WAYS TO GET ONE, in the repo's own two-URL convention
 * (rls-behavior*.test.ts, and .github/workflows/ci.yml which bootstraps rls_app
 * and exports RLS_APP_DATABASE_URL for the unit-test job):
 *   1. RLS_APP_DATABASE_URL is set — open a second connection as that role and
 *      scope it exactly the way `withOrg` does: an interactive transaction with
 *      `set_config('app.current_org', $1, true)` (= SET LOCAL). This is the CI
 *      path, because CI's own DATABASE_URL is the superuser `postgres`.
 *   2. DATABASE_URL is itself a NOBYPASSRLS role (a prod-parity local setup) —
 *      then the real `withOrg` is used directly.
 * If neither holds, there is no honest probe and the test says so and skips.
 */
export interface ScopedReader {
  label: string;
  /** orgIds of every InboxItem VISIBLE while scoped to `org` (unfiltered read). */
  itemOrgIds(org: string): Promise<string[]>;
  /** orgId of that item if visible while scoped to `org`, else null. */
  itemOrgId(org: string, id: string): Promise<string | null>;
  checkpointOrgId(org: string, id: string): Promise<string | null>;
  close(): Promise<void>;
}

export async function resolveScopedReader(): Promise<ScopedReader | null> {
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
    // Fail LOUD rather than quietly proving nothing: if RLS_APP_DATABASE_URL is
    // pointed at a bypassing role, every assertion below would pass on a table
    // with no policy at all.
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
      itemOrgIds: (org) =>
        scoped(org, async () => {
          const r = await client.query<{ orgId: string }>(`SELECT "orgId" FROM "InboxItem"`);
          return r.rows.map((x) => x.orgId);
        }),
      itemOrgId: (org, id) =>
        scoped(org, async () => {
          const r = await client.query<{ orgId: string }>(
            `SELECT "orgId" FROM "InboxItem" WHERE id = $1`,
            [id]
          );
          return r.rows[0]?.orgId ?? null;
        }),
      checkpointOrgId: (org, id) =>
        scoped(org, async () => {
          const r = await client.query<{ orgId: string }>(
            `SELECT "orgId" FROM "InboxCheckpoint" WHERE id = $1`,
            [id]
          );
          return r.rows[0]?.orgId ?? null;
        }),
      close: () => client.end(),
    };
  }

  // No app URL — is DATABASE_URL itself non-bypassing?
  const rows = await prisma.$queryRaw<{ user: string; bypass: boolean; isSuper: boolean }[]>`
    SELECT current_user AS "user", rolbypassrls AS "bypass", rolsuper AS "isSuper"
      FROM pg_roles WHERE rolname = current_user`;
  const row = rows[0];
  if (!row || row.bypass !== false || row.isSuper !== false) return null;

  return {
    label: `withOrg on DATABASE_URL (${row.user})`,
    itemOrgIds: async (org) =>
      (await withOrg(org, (tx) => tx.inboxItem.findMany({ select: { orgId: true } }))).map(
        (r) => r.orgId
      ),
    itemOrgId: async (org, id) =>
      (await withOrg(org, (tx) => tx.inboxItem.findUnique({ where: { id } })))?.orgId ?? null,
    checkpointOrgId: async (org, id) =>
      (await withOrg(org, (tx) => tx.inboxCheckpoint.findUnique({ where: { id } })))?.orgId ?? null,
    close: async () => {},
  };
}
