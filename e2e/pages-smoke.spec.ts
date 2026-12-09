/**
 * Minimal e2e smoke coverage for routes that can't just be dropped into
 * axe.spec.ts's static ROUTES list because they need seeded data / a dynamic
 * id (finding #18: /reports, /jobs, /settings had a bare axe-route-add;
 * /invoices/[loadId] needs a real billed loadId).
 *
 * For each route we assert:
 *   1. the authed shell rendered (not bounced to /login) via the same
 *      "Haulspan" brand check axe.spec.ts uses,
 *   2. no uncaught page error and no error-boundary text (app/error.tsx's
 *      "Something went wrong" — see AGENTS.md C-2/observability notes: a
 *      client-side exception on mount must not ship undetected),
 *   3. a stable landmark specific to the page (heading / known control),
 *   4. no critical/serious WCAG A/AA a11y violations (axe-core), matching the
 *      bar axe.spec.ts holds every other authed route to.
 *
 * Auth: like every spec, starts authenticated via the global-setup
 * storageState (signed session cookie) — no login route, no OAuth.
 *
 * Seeding: mirrors e2e/invoice-document.spec.ts's pg.Pool + PrismaPg adapter
 * pattern (Prisma 7 requires a driver adapter; bare `new PrismaClient()`
 * throws). We do NOT touch e2e/seed.ts — other specs assert exactly 3 rows
 * from the shared seeded tenant, so the invoice fixture here creates and
 * tears down its own load, scoped by a unique run-id loadNumber.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { deleteLoadsWithMirrors } from "./fixtures";

const BLOCKING_IMPACTS = new Set(["critical", "serious"]);
const WCAG_TAGS = ["wcag2a", "wcag2aa"] as const;

async function expectAuthedShellNoError(page: Page, path: string) {
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  await page.goto(path);
  // The authed shell brand confirms we passed auth (not bounced to /login) and
  // the shell mounted; it exists on every authed route (app-shell.tsx).
  await expect(page.getByText("Haulspan", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForLoadState("networkidle");

  // Neither app/error.tsx's route boundary nor app/global-error.tsx's fallback
  // fired — a mount-time exception must be visible here, not swallowed.
  await expect(page.getByText("Something went wrong")).not.toBeVisible();
  expect(
    pageErrors,
    `Uncaught page error(s) on ${path}:\n${pageErrors.map((e) => e.stack ?? e.message).join("\n")}`,
  ).toEqual([]);
}

async function expectNoBlockingA11yViolations(page: Page, path: string, testInfo: import("@playwright/test").TestInfo) {
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();

  const tolerated = results.violations.filter((v) => !BLOCKING_IMPACTS.has(v.impact ?? ""));
  if (tolerated.length > 0) {
    const summary = tolerated
      .map((v) => `  [${v.impact}] ${v.id} (${v.nodes.length}×): ${v.help}`)
      .join("\n");
    console.log(`[axe] ${path} — ${tolerated.length} tolerated (moderate/minor) violation(s):\n${summary}`);
  }

  const blocking = results.violations.filter((v) => BLOCKING_IMPACTS.has(v.impact ?? ""));
  if (blocking.length > 0) {
    await testInfo.attach("axe-blocking-violations.json", {
      body: JSON.stringify(blocking, null, 2),
      contentType: "application/json",
    });
  }
  const readable = blocking.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.map((n) => n.target.join(" ")),
  }));
  expect(
    blocking,
    `Critical/serious a11y violations on ${path}:\n${JSON.stringify(readable, null, 2)}`,
  ).toEqual([]);
}

test.describe("Invoice document page smoke (audit #18)", () => {
  const RUN = `PGSMOKE-${Date.now().toString(36)}`;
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

  test.beforeAll(async ({ request }) => {
    // BILLED, prod shape (mirrors invoice-document.spec.ts): invoiceStatus
    // "Paid" but invoiceNumber left NULL (imported/reconciled, never
    // web-invoiced) — isBilled() must still render the document, not 404.
    const billed = await db().load.create({
      data: {
        orgId: orgId(),
        customerName: BROKER_NAME,
        loadNumber: `${RUN}-BILLED`,
        origin: "Denver, CO",
        destination: "Omaha, NE",
        status: "Delivered",
        deliveryDate: new Date(),
        financials: {
          create: {
            orgId: orgId(),
            grossRate: 175_000,
            driverPay: 120_000,
            netProfit: 55_000,
            invoiceStatus: "Sent",
            invoiceNumber: null,
          },
        },
      },
    });
    billedLoadId = billed.id;
    // Exercise the canonical receipt writer instead of inserting a legacy
    // Paid flag that the active ACC-1 database gate correctly refuses.
    const financials = await db().financials.findUniqueOrThrow({ where: { loadId: billed.id } });
    const payment = await request.post("/api/payments", { data: {
      requestId: `${RUN}-receipt`, financialsId: financials.id, amount: "1750.00",
      direction: "receipt", method: "ach", receivedDate: new Date().toISOString().slice(0, 10),
    } });
    expect(payment.status(), await payment.text()).toBe(201);
    const paid = await db().financials.findUniqueOrThrow({ where: { loadId: billed.id } });
    expect(paid.invoiceStatus).toBe("Paid");
    expect(paid.invoiceNumber).toBeNull();
  });

  test.afterAll(async () => {
    // P6 mirrors every Load into an Order + Vehicle rows, and every
    // Financials row into OrderFinancials/LoadCompensation — see
    // deleteLoadsWithMirrors (e2e/fixtures.ts) for the dependency-safe order.
    await deleteLoadsWithMirrors([billedLoadId].filter(Boolean), orgId());
    await prisma?.$disconnect();
    await pool?.end();
    prisma = null;
    pool = null;
  });

  test("/invoices/[loadId] renders the invoice document with no error and no blocking a11y violations", async ({ page }, testInfo) => {
    const path = `/invoices/${billedLoadId}`;
    await expectAuthedShellNoError(page, path);

    // Stable landmark: the printable document rendered with this load's data,
    // not the "not yet invoiced" QueryError state.
    await expect(page.getByText("Invoice", { exact: true })).toBeVisible();
    await expect(page.getByText(BROKER_NAME)).toBeVisible();
    await expect(page.getByText("This load hasn't been invoiced yet.")).not.toBeVisible();

    await expectNoBlockingA11yViolations(page, path, testInfo);
  });
});
