/**
 * Per-test fixtures for isolated tenants.
 *
 * The default storageState (from global-setup) shares ONE seeded tenant across
 * the suite — fine for read-only flows. A spec that mutates data, or wants its
 * own clean rows, can use `test` from here: it seeds a fresh org + signed cookie,
 * sets the cookie on a clean context, and tears the tenant down afterward.
 *
 * Both the shared and per-test paths run the same env guard, so neither can
 * touch a non-test DB.
 */
import { test as base, expect, type BrowserContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { deleteLoadsWithP6Mirrors } from "../tests/helpers/p6-cleanup";
import { assertE2EAllowed } from "./env-guard";
import { seedSession, cleanupSession, type SeededSession } from "./seed";

let prisma: PrismaClient | null = null;
/**
 * Shared, adapter-constructed Prisma client for e2e specs that seed extra rows
 * (e.g. seedManyLoads). Prisma 7 requires a driver adapter — bare
 * `new PrismaClient()` throws "needs valid options". Match global-setup.ts /
 * src/lib/db.ts: pg.Pool + PrismaPg adapter. Specs MUST use this, never
 * `new PrismaClient()` directly.
 */
export function db(): PrismaClient {
  if (!prisma) {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  }
  return prisma;
}

/**
 * Delete a set of Loads (and their commercial rows) in the order the P6
 * normalization mirrors require.
 *
 * P6 (see docs/DEFECT_LOG.md + prisma/migrations/20260716*_p6_*) mirrors every
 * legacy Load into an Order, and every legacy Financials row into
 * OrderFinancials + LoadCompensation, via DB triggers. Two of those triggers
 * bite naive test cleanup:
 *   - Vehicle rows carry `assignedLoadId` FK'd to Load with `onDelete:
 *     Restrict` — deleting a Load while its mirrored Vehicle rows still exist
 *     fails the FK.
 *   - A BEFORE DELETE trigger on "Financials" RAISEs 'P6 normalized money must
 *     be removed by the governed draft cleanup' unless the mirrored
 *     OrderFinancials/LoadCompensation rows are already gone.
 *
 * A THIRD, deferred constraint trigger (p6_assert_confirmed_order_allocation,
 * DEFERRABLE INITIALLY DEFERRED — fires at the end of the statement that
 * touched Order/OrderFinancials/LoadCompensation/Load) requires a 'Confirmed'
 * Order's Load count, confirmed-LoadCompensation count, and allocation sum to
 * stay in lockstep. Deleting LoadCompensation (or OrderFinancials) while the
 * Order is still 'Confirmed' and its Loads still exist trips it ("P6
 * confirmed Order allocation does not conserve exact cents" — verified
 * empirically against the e2e DB). Flipping the Order to 'Draft' first is the
 * escape hatch the trigger itself provides (`IF order_state IS DISTINCT FROM
 * 'Confirmed' THEN RETURN NULL`) and is not gated by any compatibility-writer
 * marker for Order rows, unlike LoadCompensation's `allocationStatus`.
 *
 * Order: Order→Draft → LoadCompensation → OrderFinancials → Financials →
 * Vehicle → Load → Order (delete, only when no surviving Load still
 * references it — an Order can, in principle, have more than one Load). All
 * deletes are scoped to `orgIdValue` to match every existing cleanup call
 * site's tenant scoping.
 */
export async function deleteLoadsWithMirrors(loadIds: string[], orgIdValue: string): Promise<void> {
  await db().$transaction(async (tx) => {
    const financials = await tx.financials.findMany({
      where: { orgId: orgIdValue, loadId: { in: loadIds } },
      select: { id: true },
    });
    if (financials.length > 0) {
      await tx.invoicePayment.deleteMany({
        where: {
          orgId: orgIdValue,
          financialsId: { in: financials.map((row) => row.id) },
        },
      });
    }
    await deleteLoadsWithP6Mirrors(tx, orgIdValue, loadIds);
  });
}

type Fixtures = {
  /** A browser context already authenticated as a FRESH, isolated tenant. */
  isolatedContext: BrowserContext;
  /** Metadata about the tenant backing `isolatedContext`. */
  seeded: SeededSession;
};

export const test = base.extend<Fixtures>({
  // Playwright's fixture callback is conventionally named `use`, but that name
  // trips react-hooks/rules-of-hooks (it reads as React's use() hook in a
  // non-component). `provide` is the same callback, lint-clean.
  seeded: async ({}, provide) => {
    assertE2EAllowed();
    const secret = process.env.BETTER_AUTH_SECRET as string;
    const seeded = await seedSession(db(), secret, { role: "owner", withSampleData: true });
    await provide(seeded);
    await cleanupSession(db(), seeded);
  },

  isolatedContext: async ({ browser, baseURL, seeded }, provide) => {
    const context = await browser.newContext({ storageState: undefined });
    const { hostname } = new URL(baseURL ?? "http://localhost:3000");
    await context.addCookies([
      {
        name: seeded.cookieName,
        value: seeded.cookieValue,
        domain: hostname,
        path: "/",
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
        expires: Math.floor(Date.now() / 1000) + 24 * 60 * 60,
      },
    ]);
    await provide(context);
    await context.close();
  },
});

export { expect };
