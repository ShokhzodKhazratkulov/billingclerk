import { test, expect, db } from "./fixtures";

test("split driver options expose their visible names during keyboard selection", async ({ isolatedContext, seeded }) => {
  await db().driver.updateMany({ where: { orgId: seeded.orgId }, data: { status: "Inactive" } });
  const driver = await db().driver.create({ data: {
    orgId: seeded.orgId, name: "QA Accessible Driver", marginPercent: 25,
  } });
  const response = await isolatedContext.request.post("/api/loads", { data: {
    customerName: "QA option names", loadNumber: "QA-OPTION-NAMES",
    origin: "Dallas, TX", destination: "Austin, TX", paymentMethod: "BILL",
    schemaVersion: 2, declaredVehicleCount: 2,
    vehicles: [{ vehicleInfo: "QA Toyota" }, { vehicleInfo: "QA Honda" }],
    financials: { grossRate: 100, driverPay: 0 },
  } });
  expect(response.status(), await response.text()).toBe(200);
  const { id } = await response.json() as { id: string };
  const page = await isolatedContext.newPage();
  await page.goto(`/dispatch?mode=table&view=all&load=${id}`);
  await page.getByRole("button", { name: "Split Order across Loads", exact: true }).click();
  const selector = page.getByRole("combobox", { name: "New Load driver", exact: true });
  await selector.press("ArrowDown");
  await expect(page.getByRole("option", { name: "Choose driver…", exact: true })).toHaveCount(1);
  await selector.press("ArrowDown");
  const option = page.getByRole("option", { name: "QA Accessible Driver · keeps 75%", exact: true });
  await expect(option).toHaveCount(1);
  await expect(selector).toHaveAttribute("aria-activedescendant", await option.getAttribute("id") as string);
  await expect(page.getByRole("option", { name: driver.id, exact: true })).toHaveCount(0);
  await selector.press("Enter");
  await expect(selector).toHaveAttribute("aria-expanded", "false");
  const trigger = page.locator('[data-slot="select-trigger"]').filter({ has: selector });
  await expect(trigger.getByText("QA Accessible Driver · keeps 75%", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
});
