/**
 * Invoice document "billed" predicate (audit #8 + #16) — the SINGLE
 * isBilled() authority (src/lib/invoice.ts) shared by the invoice document
 * route and billing-view.tsx. This spec exercises the route+page through the
 * UI for the exact two shapes the predicate must distinguish:
 *
 *   1. BILLED (prod shape) — invoiceStatus="Paid", invoiceNumber=null. On the
 *      reconciled prod data MANY billed loads carry a status but a NULL
 *      invoiceNumber (imported, never web-invoiced) — an invoiceNumber-only
 *      guard would 404 every real invoice. Navigating to /invoices/<loadId>
 *      must render the printable invoice document, not a 404.
 *   2. PENDING (un-invoiced) — invoiceStatus="Pending", invoiceNumber=null.
 *      Navigating to /invoices/<loadId> must show the not-yet-invoiced state
 *      (GET /api/invoices/document 404s with "This load hasn't been invoiced
 *      yet.", which the page renders verbatim via QueryError — see
 *      src/app/invoices/[loadId]/page.tsx + src/lib/hooks/request-json.ts).
 *
 * Seeding follows the e2e/settlement-races.spec.ts Prisma-7 adapter pattern
 * (pg.Pool + PrismaPg, NOT bare `new PrismaClient()` — Prisma 7 requires a
 * driver adapter) against the already-seeded org from global-setup
 * (E2E_SEEDED_ORG_ID). `page` starts already authenticated via the global
 * storageState (signed session cookie), so no per-spec login is needed.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { test, expect } from "@playwright/test";
import { deleteLoadsWithMirrors } from "./fixtures";

const RUN = `INVDOC-${Date.now().toString(36)}`;
const BROKER_NAME = `${RUN} Broker`;

let prisma: PrismaClient | null = null;
let pool: pg.Pool | null = null;
function db(): PrismaClient {
  if (!prisma) {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  }
  return prisma;
}

function orgId(): string {
  const id = process.env.E2E_SEEDED_ORG_ID;
  expect(id, "global-setup must expose the seeded org id").toBeTruthy();
  return id!;
}

let billedLoadId: string;
let pendingLoadId: string;

test.describe("Invoice document billed predicate (audit #8 / #16)", () => {
  test.beforeAll(async ({ request }) => {
    // BILLED, prod shape: a status of Paid but invoiceNumber left NULL
    // (imported/reconciled, never web-invoiced). isBilled() must treat this
    // as billed via the status branch, not the invoiceNumber branch.
    const billed = await db().load.create({
      data: {
        orgId: orgId(),
        customerName: BROKER_NAME,
        loadNumber: `${RUN}-BILLED`,
        origin: "Chicago, IL",
        destination: "Memphis, TN",
        status: "Delivered",
        deliveryDate: new Date(),
        financials: {
          create: {
            orgId: orgId(),
            grossRate: 150_000,
            driverPay: 100_000,
            netProfit: 50_000,
            invoiceStatus: "Sent",
            invoiceNumber: null,
          },
        },
      },
    });
    billedLoadId = billed.id;
    // Reach Paid through the governed ledger; direct legacy Paid inserts are
    // correctly fenced after the canonical payment cutover.
    const financials = await db().financials.findUniqueOrThrow({ where: { loadId: billed.id } });
    const payment = await request.post("/api/payments", { data: {
      requestId: `${RUN}-receipt`, financialsId: financials.id, amount: "1500.00",
      direction: "receipt", method: "ach", receivedDate: new Date().toISOString().slice(0, 10),
    } });
    expect(payment.status(), await payment.text()).toBe(201);

    // PENDING: never invoiced — a guessable-URL nav to this loadId must 404,
    // not render a print-ready invoice (the AR-integrity hazard the guard
    // exists for).
    const pending = await db().load.create({
      data: {
        orgId: orgId(),
        customerName: BROKER_NAME,
        loadNumber: `${RUN}-PENDING`,
        origin: "Dallas, TX",
        destination: "Tulsa, OK",
        status: "Delivered",
        deliveryDate: new Date(),
        financials: {
          create: {
            orgId: orgId(),
            grossRate: 120_000,
            driverPay: 80_000,
            netProfit: 40_000,
            invoiceStatus: "Pending",
            invoiceNumber: null,
          },
        },
      },
    });
    pendingLoadId = pending.id;
  });

  test.afterAll(async () => {
    // P6 mirrors every Load into an Order + Vehicle rows, and every
    // Financials row into OrderFinancials/LoadCompensation — see
    // deleteLoadsWithMirrors (e2e/fixtures.ts) for the dependency-safe order.
    await deleteLoadsWithMirrors([billedLoadId, pendingLoadId].filter(Boolean), orgId());
    await prisma?.$disconnect();
    await pool?.end();
    prisma = null;
    pool = null;
  });

  test("a billed load (status=Paid, invoiceNumber=null) renders the invoice document", async ({ page }) => {
    await page.goto(`/invoices/${billedLoadId}`);
    await expect(page).toHaveTitle(/Invoice.*Haulspan/);
    await expect(page.getByText("Invoice", { exact: true })).toBeVisible();
    await expect(page.getByText(BROKER_NAME)).toBeVisible();
    await expect(page.getByText("This load hasn't been invoiced yet.")).not.toBeVisible();
  });

  test("a pending (un-invoiced) load shows the not-billed state, not a document", async ({ page }) => {
    // Assert the API guard directly: GET /api/invoices/document 404s for a
    // Pending, un-invoiced load.
    const res = await page.request.get(`/api/invoices/document?loadId=${pendingLoadId}`);
    expect(res.status()).toBe(404);
    expect((await res.json()).error).toBe("This load hasn't been invoiced yet.");

    // The page surfaces that same message via QueryError (request-json.ts
    // throws body.error verbatim on a non-2xx response).
    await page.goto(`/invoices/${pendingLoadId}`);
    await expect(page.getByText("This load hasn't been invoiced yet.")).toBeVisible();
    await expect(page.getByText(BROKER_NAME)).not.toBeVisible();
  });
});
