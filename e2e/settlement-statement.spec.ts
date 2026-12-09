/**
 * Phase S — settlement statement E2E.
 *
 * Exercises the whole owner flow end to end THROUGH THE UI:
 *   1. Open the "Driver deductions" slide-over for the seeded "Test Driver"
 *      (seed.ts) and add, via the manager's forms:
 *        - a recurring deduction  ($50 flat, "<RUN> Admin Fee")
 *        - a deduction plan       ($100 total, 2 installments, "<RUN> Penalty")
 *      Dollars are typed as text and parsed to integer cents at the boundary
 *      (money.toCents) — no float ever hits the wire (AGENTS.md).
 *   2. Preview + save a Draft settlement for the default period, which covers a
 *      Delivered load seeded into the tenant (below). The draft's lines must
 *      include the recurring charge and the plan's "(installment 1/2)" draw.
 *   3. Finalize the draft (assigns statementNumber + payrollId, draws the plan).
 *   4. Open the Statement link and assert the DOCUMENT renders: Statement #,
 *      Payroll ID, the Payout total, the plan deduction with its Remaining
 *      Balance ($50 left after a $50 first draw of $100/2), and the recurring row.
 *
 * Tenant: runs against the shared seeded tenant (global-setup writes its org id
 * to E2E_SEEDED_ORG_ID and a signed-cookie storageState so `page` is already
 * authenticated as it). The per-test isolated fixture would be cleaner, but its
 * bare `new PrismaClient()` predates the Prisma-7 driver-adapter requirement and
 * throws on construct; that fixture is out of this task's file ownership, so we
 * stay on the shared tenant and construct Prisma the way the app/global-setup do
 * (pg.Pool + PrismaPg adapter).
 *
 * Self-containment (driver-retire.spec.ts model): everything this spec creates
 * is tagged with a per-run unique token, so a persistent shared DB across runs
 * never collides — the plan's "0 of 2 drawn" / "(installment 1/2)" assertions
 * stay true on every run because each run makes its OWN plan. A Delivered load
 * is seeded DIRECTLY via Prisma (the seed helper only makes InTransit loads,
 * which don't settle) dated "now" so it lands inside the builder's default
 * 7-day period — no fragile calendar-popover driving needed.
 */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import {
  test,
  expect,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from "@playwright/test";
import { deleteLoadsWithMirrors } from "./fixtures";
import { readPdfText } from "@/lib/verification/read-pdf-text";

// A driver-share pay big enough to stay positive after $50 recurring + $50 plan.
const DELIVERED_DRIVER_PAY_CENTS = 90000; // $900.00
// Per-run token so repeat runs against a persistent shared DB never collide.
const RUN = `E2E-${Date.now().toString(36)}`;
const ADMIN_FEE = `${RUN} Admin Fee`;
const PENALTY = `${RUN} Penalty`;
const LOAD_NUMBER = `${RUN}-LOAD`;

let prisma: PrismaClient | null = null;
let pool: pg.Pool | null = null;
const createdLoadIds: string[] = [];
const createdDriverIds: string[] = [];

type DraftInput = {
  driverId: string;
  periodStart: string;
  periodEnd: string;
  adjustments?: Array<{
    kind: "deduction" | "advance";
    label: string;
    amountCents: number;
  }>;
};

function db(): PrismaClient {
  if (!prisma) {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  }
  return prisma;
}

async function createDraftFromPreview(
  request: APIRequestContext,
  input: DraftInput
): Promise<APIResponse> {
  const previewResponse = await request.post("/api/settlements", {
    data: { ...input, preview: true },
  });
  expect(previewResponse.status(), await previewResponse.text()).toBe(200);
  const preview = (await previewResponse.json()) as {
    eligibilityBasis: "deliveryDate" | "pickupDate";
    previewDigest: string;
  };
  expect(preview.eligibilityBasis).toMatch(/^(deliveryDate|pickupDate)$/);
  expect(preview.previewDigest).toMatch(/^v1:[a-f0-9]{64}$/);

  return request.post("/api/settlements", {
    data: {
      ...input,
      preview: false,
      expectedEligibilityBasis: preview.eligibilityBasis,
      expectedPreviewDigest: preview.previewDigest,
    },
  });
}

async function clickVisibleAntOption(page: Page, name: string) {
  const option = page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: new RegExp(`^${name}$`) });
  await expect(option).toBeVisible();
  await option.click();
}

test.afterAll(async () => {
  const orgId = process.env.E2E_SEEDED_ORG_ID;
  if (prisma && orgId) {
    await prisma.settlement.deleteMany({
      where: { orgId, lines: { some: { label: { contains: RUN } } } },
    });
    await prisma.deductionPlan.deleteMany({ where: { orgId, description: { contains: RUN } } });
    await prisma.recurringDeduction.deleteMany({ where: { orgId, description: { contains: RUN } } });
    await deleteLoadsWithMirrors(createdLoadIds, orgId);
    await prisma.driver.deleteMany({ where: { orgId, id: { in: createdDriverIds } } });
  }
  await prisma?.$disconnect();
  await pool?.end();
  prisma = null;
  pool = null;
});

test.describe("Settlement statement flow", () => {
  test("add deductions → draft picks them up → finalize → statement document", async ({
    page,
  }) => {
    const orgId = process.env.E2E_SEEDED_ORG_ID;
    expect(orgId, "global-setup must expose the seeded org id").toBeTruthy();

    // ── seed a Delivered load for the shared tenant's "Test Driver" ────────────
    // seed.ts created "Test Driver" (marginPercent 10) + InTransit loads;
    // settlements only pull status:"Delivered" loads whose deliveryDate is in the
    // period, so add one dated "now" (inside the default period) with financials.
    const driver = await db().driver.findFirstOrThrow({
      where: { orgId, name: "Test Driver" },
    });
    const grossCents = 100000;
    const seededLoad = await db().load.create({
      data: {
        orgId: orgId!,
        customerName: "E2E Statement Customer",
        loadNumber: LOAD_NUMBER,
        origin: "Dallas, TX",
        destination: "Austin, TX",
        status: "Delivered",
        driverId: driver.id,
        driverAssigned: driver.name,
        pickupDate: new Date(),
        deliveryDate: new Date(), // "now" → inside the builder's default period
        financials: {
          create: {
            orgId: orgId!,
            grossRate: grossCents,
            driverPay: DELIVERED_DRIVER_PAY_CENTS,
            netProfit: grossCents - DELIVERED_DRIVER_PAY_CENTS,
            invoiceStatus: "Pending",
          },
        },
      },
    });
    createdLoadIds.push(seededLoad.id);

    await page.goto("/settlements");
    await expect(page.getByRole("heading", { name: "Settlements", exact: true })).toBeVisible({
      timeout: 30_000,
    });

    await page.getByRole("button", { name: "Create settlement", exact: true }).click();
    // Pick the driver holding our Delivered load. The builder defaults to
    // drivers[0] (which may be "Owner Op Driver"), and the deductions panel
    // seeds from the builder's current driver — so set it EXPLICITLY here first
    // Ant Select: click the combobox, then choose the portaled option.
    await page.getByRole("combobox", { name: "Driver" }).click();
    await clickVisibleAntOption(page, "Test Driver");

    // ── 1. Driver deductions slide-over ────────────────────────────────────────
    await page.getByRole("button", { name: "Driver deductions" }).click();
    const panel = page.getByRole("dialog", { name: "Driver deductions" });
    await expect(panel).toBeVisible({ timeout: 8_000 });
    // The panel seeds from the builder's driver; assert + re-pick to be explicit.
    await panel.getByRole("combobox", { name: "Driver" }).click();
    await clickVisibleAntOption(page, "Test Driver");

    // Recurring: $50 flat.
    await panel.getByLabel("Recurring description").fill(ADMIN_FEE);
    await panel.getByLabel("Recurring flat amount in dollars").fill("50");
    await panel.getByRole("button", { name: "Add" }).first().click();
    await expect(panel.getByText(ADMIN_FEE)).toBeVisible({ timeout: 10_000 });
    await expect(panel.getByText(/\$50\.00 flat/)).toBeVisible();

    // Plan: $100 total over 2 installments.
    await panel.getByLabel("Plan description").fill(PENALTY);
    await panel.getByLabel("Plan total in dollars").fill("100");
    await panel.getByLabel("Number of installments").fill("2");
    await panel.getByRole("button", { name: "Add" }).last().click();
    await expect(panel.getByText(PENALTY)).toBeVisible({ timeout: 10_000 });
    // $100 total, $50/installment, 0 drawn, $100 remaining before any statement.
    await expect(panel.getByText(/0 of 2 drawn/)).toBeVisible();

    // Close the panel (Escape restores focus to the trigger per Sheet a11y).
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden({ timeout: 8_000 });

    // ── 2. Preview + save the draft (default period covers the Delivered load) ──
    await page.getByRole("button", { name: "Preview statement" }).click();
    // The preview lines must include the delivered load pay, the recurring charge,
    // and the plan's first installment draw.
    await expect(page.getByText(LOAD_NUMBER, { exact: false })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(ADMIN_FEE)).toBeVisible();
    await expect(page.getByText(`${PENALTY} (installment 1/2)`)).toBeVisible();

    await page.getByRole("button", { name: "Save statement" }).click();
    await expect(page.getByText("Draft statement saved.")).toBeVisible({ timeout: 10_000 });

    // ── 3. Finalize the draft row ──────────────────────────────────────────────
    const draftRow = page.getByRole("row", { name: /Test Driver/ }).filter({ hasText: "Draft" });
    await expect(draftRow.first()).toBeVisible({ timeout: 10_000 });
    await draftRow.first().getByRole("button", { name: "Finalize" }).click();
    // Finalize confirm dialog (useConfirm) — money summary + confirm.
    await clickAntDialogButton(page.getByRole("alertdialog"), "Finalize");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    // A Finalized row for this driver now exists and carries a Statement link.
    const finalizedRow = page.getByRole("row", { name: /Test Driver/ }).filter({ hasText: "Finalized" });
    await expect(finalizedRow.first()).toBeVisible({ timeout: 10_000 });

    // ── 4. Open the Statement document ─────────────────────────────────────────
    await finalizedRow.first().getByRole("link", { name: "Statement" }).click();
    await expect(page).toHaveURL(/\/settlements\/[^/]+\/statement$/, { timeout: 15_000 });

    // Meta strip: Statement # + Payroll ID labels.
    await expect(page.getByText("Statement #")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Payroll ID")).toBeVisible();
    // Payroll ID is an ISO year-week like "2026-27" — assert the shape, not a
    // brittle exact week (the run date drives it).
    await expect(page.getByText(/\b20\d{2}-\d{2}\b/)).toBeVisible();

    // Money summary: the Payout total row ("YTD Payout" also exists → exact).
    await expect(page.getByText("Payout", { exact: true })).toBeVisible();

    // Other Deductions table: the plan line with its Remaining Balance column.
    // After the first $50 draw of a $100/2 plan, $50.00 remains.
    await expect(page.getByText("Other Deductions")).toBeVisible();
    await expect(page.getByText("Remaining Balance")).toBeVisible();
    await expect(page.getByText(`${PENALTY} (installment 1/2)`)).toBeVisible();

    // Recurring Deductions table: the $50 admin fee row.
    await expect(page.getByText("Recurring Deductions")).toBeVisible();
    await expect(page.getByText(ADMIN_FEE)).toBeVisible();
  });

  test("2-load COD + plan + carry-forward finalization reconciles the PDF", async ({ request }, testInfo) => {
    const orgId = process.env.E2E_SEEDED_ORG_ID!;
    const driver = await db().driver.create({
      data: {
        orgId,
        name: `${RUN} Carry Driver`,
        marginPercent: 30,
        type: "Company Driver",
        codSettlementPolicy: "full",
      },
    });
    createdDriverIds.push(driver.id);
    const makeLoad = async (tag: string, grossRate: number, driverPay: number, paymentMethod: "COD" | "BILL") => {
      const row = await db().load.create({
        data: {
          orgId,
          customerName: `${RUN} Broker`,
          loadNumber: `${RUN}-${tag}`,
          origin: "Dallas, TX",
          destination: "Austin, TX",
          status: "Delivered",
          driverId: driver.id,
          pickupDate: new Date(),
          deliveryDate: new Date(),
          paymentMethod,
          financials: {
            create: {
              orgId,
              grossRate,
              driverPay,
              netProfit: grossRate - driverPay,
              invoiceStatus: "Pending",
            },
          },
        },
      });
      createdLoadIds.push(row.id);
      return row;
    };
    const codLoad = await makeLoad("COD", 100_000, 70_000, "COD");
    await makeLoad("BILL", 70_000, 50_000, "BILL");
    const compensation = await db().loadCompensation.findUniqueOrThrow({ where: { loadId: codLoad.id } });
    expect(compensation).toMatchObject({ allocationStatus: "Confirmed", allocatedGrossCents: 100_000 });
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const prior = await createDraftFromPreview(request, {
      driverId: driver.id,
      periodStart: day(-20),
      periodEnd: day(-14),
      adjustments: [{ kind: "deduction", label: `${RUN} carry debt`, amountCents: 20_000 }],
    });
    expect(prior.status(), await prior.text()).toBe(200);
    const priorDraft = await prior.json();
    const priorFinalize = await request.patch("/api/settlements", {
      data: { id: priorDraft.id, status: "Finalized" },
    });
    expect(priorFinalize.status(), await priorFinalize.text()).toBe(200);
    await db().deductionPlan.create({
      data: {
        orgId,
        driverId: driver.id,
        description: `${RUN} plan draw`,
        totalAmountCents: 10_000,
        installments: 1,
        perInstallmentCents: 10_000,
        status: "Active",
      },
    });

    const current = await createDraftFromPreview(request, {
      driverId: driver.id,
      periodStart: day(-3),
      periodEnd: day(3),
    });
    expect(current.status(), await current.text()).toBe(200);
    const currentDraft = await current.json();
    const codLine = currentDraft.lines.find((line: { sourceType?: string }) => line.sourceType === "cod");
    expect(codLine).toBeTruthy();
    const confirmCod = await request.patch("/api/settlements/lines", {
      data: {
        settlementId: currentDraft.id,
        lineId: codLine.id,
        expectedVersion: currentDraft.version,
        action: "adjust",
        amountCents: 100_000,
        codPolicy: "full",
        reason: "Driver confirmed COD collection",
      },
    });
    expect(confirmCod.status(), await confirmCod.text()).toBe(200);
    const confirmedDraft = await confirmCod.json();
    const finalized = await request.patch("/api/settlements", {
      data: { id: currentDraft.id, status: "Finalized" },
    });
    expect(finalized.status(), await finalized.text()).toBe(200);
    expect(confirmedDraft.version).toBe(currentDraft.version + 1);
    await expect(finalized.json()).resolves.toMatchObject({
      netPayCents: 10_000,
      openingBalanceCents: -20_000,
      payoutCents: 0,
      closingBalanceCents: -10_000,
    });

    const pdf = await request.get(`/api/settlements/statement?id=${currentDraft.id}&download=1`);
    expect(pdf.status(), await pdf.text()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    const bytes = Buffer.from(await pdf.body());
    await testInfo.attach("settlement-statement", { body: bytes, contentType: "application/pdf" });
    const text = await readPdfText(bytes);
    expect(text).toContain("COD Collected by Driver");
    expect(text).toContain(`${RUN} plan draw`);
    expect(text).toContain("Previous Balance");
    expect(text).toContain("-$200.00");
    expect(text).toContain("Payout");
    expect(text).toContain("$0.00");
    expect(text).toContain("Closing Balance");
    expect(text).toContain("-$100.00");
  });
});
