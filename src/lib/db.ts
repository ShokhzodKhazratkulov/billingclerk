import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const connectionString = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

// Explicit pool sizing. node-pg defaults to max:10 but leaving it implicit hid
// the concurrency ceiling: every withOrg() checks out one connection for the
// life of its interactive transaction, so >max concurrent governed requests
// queue then time out. On Neon's pooled endpoint each warm (serverless) instance
// holds its own pool, so keep per-instance max modest. connectionTimeoutMillis
// fails fast (clear error) instead of hanging when the pool is saturated.
const pool = new pg.Pool({
  connectionString,
  max: 10,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
});
const adapter = new PrismaPg(pool);

export type RlsRoleRow = { user: string; bypass: boolean; isSuper: boolean };

/**
 * Pure decision half of the RLS role guard — separated so both branches are
 * unit-testable without a live connection. Superusers bypass RLS regardless of
 * the rolbypassrls flag, so both attributes disqualify. Returns the role name
 * on pass; throws on fail.
 */
export function evaluateRlsRole(row: RlsRoleRow | undefined): string {
  if (!row) {
    throw new Error("[db] RLS role check failed: could not resolve current_user.");
  }
  // Fail CLOSED on a malformed capability row: `row.bypass || row.isSuper` treats
  // undefined/null as SAFE, so a future refactor of the probe query (renamed alias,
  // dropped column) would silently pass a row that proves nothing. Unreachable with
  // today's query (rolbypassrls/rolsuper are NOT NULL bools), but the guard must not
  // depend on that staying true. (PR-9 skeptic finding A1.)
  if (typeof row.bypass !== "boolean" || typeof row.isSuper !== "boolean") {
    throw new Error(
      "[db] RLS role check: malformed capability row (non-boolean bypass/isSuper) — failing closed."
    );
  }
  if (row.bypass || row.isSuper) {
    throw new Error(
      `[db] FATAL: connected as "${row.user}" (bypassrls=${row.bypass}, ` +
        `superuser=${row.isSuper}) — every row-level security policy is INERT and ` +
        `tenant isolation is OFF. Point DATABASE_URL at the rls_app role ` +
        `(db/rls_app_grants.sql, docs/RLS_ACTIVATION.md).`
    );
  }
  return row.user;
}

/**
 * Is `err` a TRANSIENT connection failure (the connect itself never completed /
 * dropped), as opposed to a definitive answer from the DB?
 *
 * This gates the RETRY in assertRlsRole. It must match ONLY connect-level
 * flakiness — a Neon cold start that blew past connectionTimeoutMillis, a
 * dropped socket, a reset — and NEVER a query that ran and returned a row. A
 * row (even a bad-role one) is a definitive security answer and must never be
 * retried. We match on the exact strings node-pg / the pool surface for these:
 *   - "Connection terminated due to connection timeout"  (pool acquire timeout)
 *   - "Connection terminated unexpectedly"                (socket dropped)
 *   - "timeout expired"                                   (pg connect timeout)
 *   - "Authentication timed out"                         (Neon pooler auth handshake)
 *   - ECONNRESET / ETIMEDOUT / ECONNREFUSED / EPIPE / ENOTFOUND  (socket errors)
 * A pg error carries `code` for the socket cases; the pool timeouts are plain
 * Error messages, so we check the message too. Anything we don't recognize is
 * treated as NON-transient → NOT retried → surfaced (fail toward re-throw).
 */
export function isTransientConnectError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string") {
    if (["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EPIPE", "ENOTFOUND"].includes(code)) {
      return true;
    }
  }
  const message = (err as { message?: unknown }).message;
  if (typeof message !== "string") return false;
  return (
    /connection terminated/i.test(message) ||
    /connection timeout/i.test(message) ||
    /authentication timed out/i.test(message) ||
    /timeout expired/i.test(message) ||
    /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND/i.test(message)
  );
}

/** Boot must not spend the function's availability budget on one role probe.
 * Five seconds is enough to catch a healthy DB without recreating the measured
 * ~53s four-timeout path. */
export const RLS_LIVE_PROBE_TIMEOUT_MS = 5_000;

/** The raw role-probe query. It uses a dedicated, tightly bounded client rather
 * than the application pool's longer request-oriented timeout. */
async function queryRlsRoleRow(): Promise<RlsRoleRow | undefined> {
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: RLS_LIVE_PROBE_TIMEOUT_MS,
    query_timeout: RLS_LIVE_PROBE_TIMEOUT_MS,
    statement_timeout: RLS_LIVE_PROBE_TIMEOUT_MS,
  });
  try {
    await client.connect();
    const { rows } = await client.query<RlsRoleRow>(`
      SELECT current_user AS "user", rolbypassrls AS "bypass", rolsuper AS "isSuper"
      FROM pg_roles WHERE rolname = current_user`);
    return rows[0];
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Build a request-time role verifier that shares one in-flight probe across
 * concurrent callers and memoizes only a definitive successful answer. A
 * transient connection failure is deliberately NOT memoized: the affected
 * request fails closed, while the next request gets a fresh live probe instead
 * of inheriting a poisoned server instance.
 */
export function makeRlsRoleVerifier(
  probe: () => Promise<RlsRoleRow | undefined>
): () => Promise<void> {
  let verified = false;
  let inFlight: Promise<void> | undefined;

  return async () => {
    if (verified) return;
    if (!inFlight) {
      inFlight = probe()
        .then((row) => {
          const user = evaluateRlsRole(row);
          verified = true;
          console.log(
            `[db] RLS role check passed: "${user}" (NOBYPASSRLS, non-superuser).`
          );
        })
        .finally(() => {
          inFlight = undefined;
        });
    }
    await inFlight;
  };
}

const verifyRuntimeRlsRole = makeRlsRoleVerifier(queryRlsRoleRow);

function runtimeRlsAssertionEnabled(): boolean {
  return process.env.VERCEL_ENV === "production" || process.env.RLS_ASSERT === "1";
}

/** Fail closed immediately before the first application database operation. */
export async function ensureRuntimeRlsRole(): Promise<void> {
  if (!runtimeRlsAssertionEnabled()) return;
  await verifyRuntimeRlsRole();
}

/** Fixed backoff schedule (ms) between the retryable connect attempts. Neon
 * cold starts can take several seconds; three tries over ~13s covers a slow
 * wake without leaving the instance broken for a whole warm lifetime. */
const RLS_RETRY_BACKOFF_MS = [1_000, 3_000, 9_000] as const;

/**
 * Pure, injectable core of the RLS role guard's retry loop — the `probe` (the
 * DB query) and `sleep` are passed in so this is unit-testable with NO live
 * connection and NO real timers. Prod calls it with the real query + setTimeout
 * (assertRlsRole below). Its contract is the whole security story:
 *   • probe RESOLVES a row → evaluateRlsRole decides IMMEDIATELY (bad role
 *     throws on the first attempt, no retry); pass returns the role name.
 *   • probe REJECTS with a transient connect error → retry per backoff.
 *   • probe REJECTS with anything else → rethrow immediately (no retry).
 *   • retries exhausted → THROW. Never returns without current live proof of
 *     a good role.
 */
export async function runRlsRoleCheck(
  probe: () => Promise<RlsRoleRow | undefined>,
  sleep: (ms: number) => Promise<void>
): Promise<string> {
  let lastTransient: unknown;
  for (let attempt = 0; attempt < RLS_RETRY_BACKOFF_MS.length + 1; attempt++) {
    let row: RlsRoleRow | undefined;
    try {
      row = await probe();
    } catch (err) {
      // Non-transient errors (auth rejected, SQL error, anything unrecognized)
      // are NOT connect flakiness — surface them immediately, do not retry.
      if (!isTransientConnectError(err)) throw err;
      lastTransient = err;
      const backoff = RLS_RETRY_BACKOFF_MS[attempt];
      if (backoff === undefined) break; // out of retries → fall through to throw
      console.warn(
        `[db] RLS role probe: transient connect failure (attempt ${attempt + 1}/` +
          `${RLS_RETRY_BACKOFF_MS.length + 1}), retrying in ${backoff}ms — ${String(
            (err as { message?: unknown })?.message ?? err
          )}`
      );
      await sleep(backoff);
      continue;
    }
    // A row came back: this is a DEFINITIVE security answer. evaluateRlsRole
    // throws on a bad role (fail-closed) or returns the role name on pass —
    // either way we're DONE, no retry on a definitive answer.
    return evaluateRlsRole(row);
  }
  // All connect retries exhausted. FAIL CLOSED — we never verified the role, so
  // we must not let the instance boot as if RLS were confirmed.
  throw new Error(
    "[db] RLS role check FAILED: could not connect to verify the runtime role " +
      `after ${RLS_RETRY_BACKOFF_MS.length + 1} attempts (transient connect ` +
      `failures). Failing closed. Last error: ${String(
        (lastTransient as { message?: unknown })?.message ?? lastTransient
      )}`
  );
}

/**
 * RLS role guard (runtime half). The entire tenant-isolation guarantee assumes
 * the runtime connects as a NOBYPASSRLS, non-superuser role (rls_app —
 * db/rls_app_grants.sql). If DATABASE_URL silently points at the owner role,
 * every policy is inert with zero signal. Called from instrumentation.ts on
 * PRODUCTION only — preview/dev/local/CI deliberately run as the owner role
 * (RLS-coverage test + migrations need it; docs/RLS_ACTIVATION.md). Opt in
 * outside prod with RLS_ASSERT=1.
 *
 * This is the last-resort runtime defense: it fails CLOSED (every request
 * 500s with this message in the logs) if a misconfigured instance boots. The
 * actual deploy gate is scripts/assert-rls-role.mjs, which runs inside
 * `npm run build` and fails a production BUILD before it can ship.
 *
 * ── AVAILABILITY RETRY (PR-9) ────────────────────────────────────────────────
 * This runs in instrumentation.ts's register() at instance BOOT. A single Neon
 * slow/cold connect that blew past the pool's connectionTimeoutMillis made the
 * register hook THROW, which fails the whole serverless instance — every request
 * routed to it then 500s (26× "Connection terminated due to connection timeout"
 * on statement/invoice .rsc pages in 3 days). Those were TRANSIENT connect
 * blips, not a real misconfiguration.
 *
 * So we RETRY the role-probe QUERY on transient CONNECT failures only
 * (isTransientConnectError): 3 attempts with 1s/3s/9s backoff. This loosens
 * AVAILABILITY only — it NEVER loosens the SECURITY decision:
 *   • A DEFINITIVE answer (any row came back) → evaluateRlsRole decides
 *     IMMEDIATELY. A bad-role row (bypassrls/superuser) throws on the FIRST
 *     attempt, with NO retry — a real misconfiguration must never be retried
 *     into looking transiently-broken.
 *   • Only a transient CONNECT failure is retried.
 *   • If all retries exhaust, THROW. No path returns success without a current
 *     live capability answer.
 */
export async function assertRlsRole(): Promise<void> {
  const user = await runRlsRoleCheck(
    queryRlsRoleRow,
    (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  );
  console.log(`[db] RLS role check passed: "${user}" (NOBYPASSRLS, non-superuser).`);
}

function createPrismaClient(): PrismaClient {
  const client = new PrismaClient({ adapter });
  const guardedClient = client.$extends({
    name: "runtime-rls-role-guard",
    query: {
      async $allOperations({ args, query }) {
        await ensureRuntimeRlsRole();
        return query(args);
      },
    },
  });

  // `$extends` keeps the full PrismaClient runtime surface, but its generated
  // internal-args type makes model delegates incompatible with
  // `Prisma.TransactionClient | typeof prisma` at otherwise valid call sites.
  // Publish the stable PrismaClient boundary; the guarded runtime object is
  // still the value returned, so every operation continues through the hook.
  return guardedClient as PrismaClient;
}

type AppPrismaClient = ReturnType<typeof createPrismaClient>;

const globalForPrisma = globalThis as unknown as {
  prisma: AppPrismaClient | undefined;
};

const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

export default prisma;
