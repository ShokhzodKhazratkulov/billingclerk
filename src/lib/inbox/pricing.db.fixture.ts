import pg from "pg";
import prisma from "../db";
import { itemFields } from "./spine-schema.db.fixture";

/**
 * SEEDING HARNESS for the R4 database-backed tests (`reprice.db.test.ts`,
 * `read.db.test.ts`).
 *
 * Split out of the test files for the 600-LOC ceiling, following the
 * `spine-schema.db.fixture.ts` precedent this file deliberately REUSES: the
 * InboxItem column set lives there, in one place, so a NOT-NULL column added to
 * the spine breaks every seeder at once instead of one of them silently.
 *
 * Rows are created with the OWNER connection (`prisma`, not `withOrg`) because
 * seeding is setup, not the thing under test — the assertions themselves run
 * through `withOrg`/the read service, which is where tenant scoping matters.
 */

export const HAS_DB = !!process.env.DATABASE_URL;

/** A signing secret for the cursor, so pagination assertions can run. Only set
 *  when the environment has not already provided one. */
export function ensureCursorSecret(): void {
  if ((process.env.BETTER_AUTH_SECRET ?? "").length < 16) {
    process.env.BETTER_AUTH_SECRET = "inbox-r4-test-secret-0123456789";
  }
}

export async function createOrg(id: string, name: string): Promise<void> {
  await prisma.organization.create({ data: { id, name } });
}

/**
 * Deletes everything this run created. `Organization.onDelete: Cascade` carries
 * the spine and the domain rows with it, so one delete is the whole teardown.
 *
 * MEASURED, not assumed: the cascade reaches `Financials`, which carries the
 * BEFORE DELETE trigger `p6_reject_unmirrored_financial_delete_before`
 * (20260716180000 / 20260716235500). Ungoverned it raises "P6 normalized money
 * must be removed by the governed draft cleanup" and the teardown fails. The
 * repo's own governed writers clear it with a transaction-local marker
 * (`src/lib/p6/split-order.ts:68` and siblings); the same marker is set here, in
 * ONE transaction with the delete, so `SET LOCAL` scope covers the cascade.
 */
export async function dropOrg(id: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
    await tx.organization.deleteMany({ where: { id } });
  });
}

export interface SeedInvoice {
  loadId: string;
  financialsId: string;
  grossRate: number;
  paidAmountCents: number | null;
}

/** One Load + its 1:1 Financials. `driverPay`/`netProfit` are only present
 *  because the columns are NOT NULL; nothing in exposure pricing reads them. */
export async function seedInvoice(orgId: string, invoice: SeedInvoice): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // This fixture deliberately stages pre-ledger payment cache state so the
    // exposure reprice can measure legacy invoices after ACC-1 activation.
    // The operator-only reconciliation marker keeps that setup explicit.
    if (invoice.paidAmountCents !== null) {
      await tx.$executeRawUnsafe("SET LOCAL app.acc1_reconcile = 'on'");
    }
    await tx.load.create({
      data: {
        id: invoice.loadId,
        orgId,
        origin: "Origin",
        destination: "Destination",
        customerName: "Fixture Customer",
      },
    });
    await tx.financials.create({
      data: {
        id: invoice.financialsId,
        orgId,
        loadId: invoice.loadId,
        grossRate: invoice.grossRate,
        driverPay: 0,
        netProfit: invoice.grossRate,
        paidAmountCents: invoice.paidAmountCents,
      },
    });
  });
}

/** One PaymentEvidence row. `amountCents` may be null — that is the "the payer's
 *  document named no amount" case, which must NOT price the card at zero. */
export async function seedEvidence(
  orgId: string,
  id: string,
  amountCents: number | null
): Promise<void> {
  await prisma.paymentEvidence.create({
    data: {
      id,
      orgId,
      payerLabel: "FIXTURE PAYER",
      claimedRef: id,
      normalizedRef: id.toUpperCase(),
      amountCents,
      method: "manual-paste",
      parsedBy: "adapter:fixture",
      status: "Unmatched",
    },
  });
}

export type ItemOverrides = Record<string, unknown>;

/** Bulk-create InboxItems from `itemFields`, so the NOT-NULL column set stays
 *  owned by one module. `createMany` because these tests seed hundreds of rows
 *  and per-row creates would dominate their runtime. */
export async function seedItems(
  orgId: string,
  specs: readonly { id: string; over?: ItemOverrides }[]
): Promise<void> {
  await prisma.inboxItem.createMany({
    data: specs.map((spec) => itemFields(orgId, spec.id, spec.over ?? {})),
  });
}

// ---------------------------------------------------------------------------
// Live SQL capture — for the planner test
// ---------------------------------------------------------------------------

export interface CapturedStatement {
  text: string;
  values: unknown[];
}

/**
 * Records the SQL (and the BOUND VALUES) the Prisma client actually sends while
 * `run` executes.
 *
 * WHY A DRIVER PATCH RATHER THAN A PASTED STRING. `read-plan.db.test.ts` used to
 * carry the read service's SQL as a hand-pasted constant scraped once from the
 * Postgres log. That constant is the thing being EXPLAINed, so the moment the
 * read path's `where`/`orderBy` changes, the planner test keeps passing while
 * measuring a statement the application no longer sends — a guard that protects
 * nothing (and it nearly happened: the C-1 keyset fix changed the WHERE shape
 * from a spread to an `AND`). Capturing at the driver makes the constant a
 * DRIFT ALARM instead of the subject.
 *
 * `pg.Client.prototype.query` is where every statement lands — `withOrg` runs an
 * interactive transaction, so Prisma checks a client out of the pool and issues
 * on it. `pg.Pool.prototype.query` is patched too, for any non-transactional
 * call; duplicates are harmless because callers filter by statement shape.
 *
 * Prototype patching, not `vi.mock`: `src/lib/db` builds its Pool at import
 * time, so the instance already exists by the time a test runs — but it shares
 * these prototypes, so patching them still intercepts it.
 */
export async function captureSql<T>(run: () => Promise<T>): Promise<{
  result: T;
  statements: CapturedStatement[];
}> {
  const statements: CapturedStatement[] = [];
  type Queryable = { query: (...args: unknown[]) => unknown };
  const poolProto = pg.Pool.prototype as unknown as Queryable;
  const clientProto = pg.Client.prototype as unknown as Queryable;
  const originalPool = poolProto.query;
  const originalClient = clientProto.query;

  function record(first: unknown, second: unknown): void {
    const text = typeof first === "string" ? first : (first as { text?: unknown })?.text;
    if (typeof text !== "string") return;
    const inlineValues = (first as { values?: unknown })?.values;
    const values = Array.isArray(inlineValues)
      ? inlineValues
      : Array.isArray(second)
        ? second
        : [];
    statements.push({ text, values });
  }

  poolProto.query = function patchedPool(this: unknown, ...args: unknown[]) {
    record(args[0], args[1]);
    return originalPool.apply(this, args);
  };
  clientProto.query = function patchedClient(this: unknown, ...args: unknown[]) {
    record(args[0], args[1]);
    return originalClient.apply(this, args);
  };

  try {
    const result = await run();
    return { result, statements };
  } finally {
    poolProto.query = originalPool;
    clientProto.query = originalClient;
  }
}

/** The one captured statement that reads the item page: the `InboxItem` SELECT
 *  carrying the five-key ORDER BY. Throws rather than returning undefined — a
 *  planner test that silently explained nothing is worse than a failing one. */
export function findPageStatement(statements: readonly CapturedStatement[]): CapturedStatement {
  const match = statements.filter(
    (s) => /FROM\s+"public"\."InboxItem"/.test(s.text) && /ORDER BY/.test(s.text)
  );
  if (match.length === 0) {
    throw new Error(
      `captureSql recorded no InboxItem page SELECT (saw ${statements.length} statements: ` +
        `${statements.map((s) => s.text.slice(0, 60)).join(" | ")})`
    );
  }
  return match[match.length - 1];
}
