import { test, expect, db } from "./fixtures";

test("dashboard Late link retains its explicit queue after a warm Dispatch visit", async ({ isolatedContext, seeded }) => {
  const pickupDate = new Date(Date.now() - 2 * 86_400_000);
  await db().load.updateMany({
    where: { orgId: seeded.orgId },
    data: { status: "Pending", pickupDate, deliveryDate: null },
  });
  await db().load.create({ data: {
    orgId: seeded.orgId, loadNumber: "QA-WARM-UNASSIGNED", customerName: "QA Warm Cache",
    origin: "Dallas, TX", destination: "Austin, TX", status: "Pending", pickupDate,
  } });
  const page = await isolatedContext.newPage();
  await page.goto("/dispatch?view=unassigned&mode=table");
  await expect(page.getByText("1–1 of 1", { exact: true })).toBeVisible();
  for (let visit = 0; visit < 2; visit += 1) {
    await page.getByRole("link", { name: "Dashboard", exact: true }).click();
    await page.getByRole("link", { name: "View Late", exact: true }).click();
    await expect(page.getByRole("radio", { name: "All 4", exact: true })).toBeChecked();
    await expect(page).toHaveURL(/view=all/);
    await expect(page.getByText("1–4 of 4", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Dashboard", exact: true }).click();
    await page.getByRole("link", { name: "View Unassigned loads", exact: true }).click();
    await expect(page.getByRole("radio", { name: "Unassigned 1", exact: true })).toBeChecked();
    await expect(page.getByText("1–1 of 1", { exact: true })).toBeVisible();
  }
});

for (const key of ["Enter", "Space"]) {
  test(`Fleet truck details are reachable by Tab and ${key}`, async ({ isolatedContext, seeded }) => {
    await db().orgConfig.upsert({
      where: { orgId_key: { orgId: seeded.orgId, key: "fleetAssets.enabled" } },
      create: { orgId: seeded.orgId, key: "fleetAssets.enabled", value: "true" },
      update: { value: "true" },
    });
    const truck = await db().truck.create({ data: { orgId: seeded.orgId, unitNumber: "QA-KEYBOARD" } });
    const page = await isolatedContext.newPage();
    await page.goto("/fleet");
    const row = page.getByRole("row").filter({ hasText: "QA-KEYBOARD" });
    await expect(row).toBeVisible();
    await page.getByRole("button", { name: "Status", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("region", { name: "Scrollable data table" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(row.getByRole("button", { name: "Open truck QA-KEYBOARD", exact: true })).toBeFocused();
    await page.keyboard.press(key);
    await expect(page).toHaveURL(new RegExp(`/fleet/truck/${truck.id}$`));
    await expect(page.getByRole("heading", { name: "Truck QA-KEYBOARD", exact: true })).toBeVisible();
  });
}
