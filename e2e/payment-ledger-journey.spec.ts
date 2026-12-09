/** Real owner journey: post -> history -> reverse -> reopened invoice. */
import { expectOpenAntDialog } from "./helpers/open-ant-dialog";
import { test, expect, db } from "./fixtures";

test("records a payment, exposes retained history, and reverses it", async ({
  isolatedContext,
  seeded,
}) => {
  const page = await isolatedContext.newPage();
  await page.goto("/billing");

  const row = page.locator("tbody tr").filter({ hasText: "Acme Freight" });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  const status = row.getByRole("combobox", {
    name: "Invoice status for load L-1001",
  });
  await status.click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: /^Paid$/ })
    .click();

  const dialog = page.getByRole("dialog", { name: "Record payment activity" });
  await expectOpenAntDialog(dialog);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Amount (USD)")).toHaveValue("1000.00");
  await dialog.getByLabel("Reference / check # (optional)").fill("E2E-ACH-1001");
  const postResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/payments") &&
    response.request().method() === "POST"
  );
  await dialog.getByRole("button", { name: "Post activity" }).click();
  expect((await postResponse).status()).toBe(201);
  await expect(dialog).toBeHidden();
  await expect(row.getByTitle("Paid", { exact: true })).toBeVisible();

  await row.getByRole("button", { name: "Open load L-1001 for Acme Freight" }).click();
  const history = page.getByText("Payment history", { exact: true }).locator(
    "xpath=ancestor::div[contains(@class,'space-y-3')][1]",
  );
  await expect(history).toContainText("E2E-ACH-1001", { timeout: 30_000 });
  await expect(history).toContainText("$1,000.00");
  const receipt = history.locator("li").filter({ hasText: "E2E-ACH-1001" });
  await receipt.getByRole("button", { name: "Reverse" }).click();
  await receipt.getByLabel("Reason for reversing payment").fill("E2E payment correction");

  const reverseResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/payments/void") &&
    response.request().method() === "POST"
  );
  await receipt.getByRole("button", { name: "Confirm reversal" }).click();
  expect((await reverseResponse).status()).toBe(201);
  await expect(history).toContainText("Reversed");
  await expect(history).toContainText("Reversal");
  await expect(history).toContainText("E2E payment correction");
  await expect(receipt.getByText("$1,000.00", { exact: true })).toBeVisible();

  const load = await db().load.findFirstOrThrow({
    where: { orgId: seeded.orgId, loadNumber: "L-1001" },
    select: {
      financials: {
        select: {
          invoiceStatus: true,
          paidAmountCents: true,
          writeOffCents: true,
          payments: {
            orderBy: { createdAt: "asc" },
            select: { direction: true, voidedAt: true, reversesPaymentId: true },
          },
        },
      },
    },
  });
  expect(load.financials).toMatchObject({
    invoiceStatus: "Sent",
    paidAmountCents: null,
    writeOffCents: null,
    payments: [
      { direction: "receipt", voidedAt: expect.any(Date), reversesPaymentId: null },
      { direction: "reversal", voidedAt: null, reversesPaymentId: expect.any(String) },
    ],
  });
});

test("credits and writes off a cancelled invoiced balance while preserving posted cash", async ({ isolatedContext, seeded }) => {
  const invoice = await db().financials.findFirstOrThrow({ where: { orgId: seeded.orgId, load: { loadNumber: "L-1001" } } });
  await db().financials.update({ where: { id: invoice.id }, data: { invoiceStatus: "Sent", invoiceNumber: "E2E-AR-CREDIT" } });
  const api = isolatedContext.request;
  expect((await api.post("/api/payments", { data: { financialsId: invoice.id, requestId: crypto.randomUUID(), amount: "250.00", direction: "receipt", method: "ach", receivedDate: "2026-09-30" } })).status()).toBe(201);
  expect((await api.put("/api/loads", { data: { id: invoice.loadId, status: "Cancelled" } })).status()).toBe(200);
  const page = await isolatedContext.newPage();
  await page.goto("/billing");
  await page.getByRole("button", { name: "Open load L-1001 for Acme Freight" }).click();
  const history = page.getByText("Payment history", { exact: true }).locator("xpath=ancestor::div[contains(@class,'space-y-3')][1]");
  await expect(history).toContainText("$750.00");
  const dialog = page.getByRole("dialog", { name: "Record payment activity" });
  for (const [activity, amount, confirm, remaining] of [
    ["Credit invoice", "100.00", "Confirm credit", "$650.00"],
    ["Write off balance", "650.00", "Confirm write-off", "$0.00"],
  ]) {
    await page.getByRole("button", { name: "Payment / credit / write-off" }).click();
    await expectOpenAntDialog(dialog);
    await dialog.getByLabel("Activity").click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: new RegExp(`^${activity}$`) }).click();
    await dialog.getByLabel("Amount (USD)").fill(amount);
    await expect(dialog.getByRole("button", { name: confirm })).toBeDisabled();
    await dialog.getByLabel("Reason (required)").fill(`Synthetic ${activity}`);
    if (activity === "Write off balance") {
      await dialog.getByLabel("Short-pay reason").click();
      await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: /^rate dispute$/ }).click();
    }
    const response = page.waitForResponse(r => r.url().endsWith("/api/payments") && r.request().method() === "POST");
    await dialog.getByRole("button", { name: confirm }).click();
    expect((await response).status()).toBe(201);
    await expect(dialog).toBeHidden();
    await expect(history).toContainText(remaining);
  }
  await expect(history).toContainText("Invoice credit");
  await expect(history).toContainText("Synthetic Write off balance");
  const final = await db().financials.findUniqueOrThrow({ where: { id: invoice.id }, include: { payments: true } });
  expect(final).toMatchObject({ invoiceStatus: "Paid", grossRate: 100000, paidAmountCents: 25000, writeOffCents: 75000 });
  expect(final.payments).toHaveLength(3);
  expect(final.payments.find(p => p.direction === "receipt")).toMatchObject({ amountCents: 25000, voidedAt: null });
});

test("voids an unpaid invoice with a reason and preserves its audit history", async ({ isolatedContext, seeded }) => {
  const invoice = await db().financials.findFirstOrThrow({ where: { orgId: seeded.orgId, load: { loadNumber: "L-1001" } } });
  await db().financials.update({ where: { id: invoice.id }, data: { invoiceStatus: "Sent", invoiceNumber: "E2E-AR-VOID", dueDate: new Date(Date.now() + 86400000) } });
  const page = await isolatedContext.newPage();
  await page.goto("/billing?tab=payments");
  await page.getByRole("button", { name: /payment details for load L-1001/ }).click();
  await page.getByRole("button", { name: "Void invoice", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Void invoice for load L-1001?" });
  await expectOpenAntDialog(dialog);
  await expect(dialog.getByRole("button", { name: "Confirm void" })).toBeDisabled();
  await dialog.getByLabel("Reason", { exact: true }).fill("Synthetic invoice correction");
  const response = page.waitForResponse(r => r.url().endsWith("/api/invoices/void") && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "Confirm void" }).click();
  expect((await response).status()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: /payment details for load L-1001/ })).toHaveCount(0);
  expect(await db().financials.findUniqueOrThrow({ where: { id: invoice.id } })).toMatchObject({ grossRate: 100000, invoiceVoidedAt: expect.any(Date), invoiceNumber: null });
  expect(await db().auditLog.count({ where: { orgId: seeded.orgId, entityId: invoice.loadId, action: "invoice.void" } })).toBe(1);
});
