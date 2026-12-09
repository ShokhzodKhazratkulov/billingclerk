import { test, expect, db } from "./fixtures";

test("a successful driver invitation clears the driver and permits selecting it again", async ({ isolatedContext, seeded }) => {
  const driver = await db().driver.create({ data: {
    orgId: seeded.orgId, name: "QA Reset Driver", marginPercent: 25,
  } });
  const page = await isolatedContext.newPage();
  await page.goto("/settings?tab=team");
  await page.getByRole("textbox", { name: "Email address to invite" }).fill("qa-reset@example.test");
  await page.getByRole("combobox", { name: "Role for invited member" }).click();
  await page.locator(".ant-select-item-option-content").getByText("driver", { exact: true }).click();
  const selector = page.getByRole("combobox", { name: "Driver profile for invited member" });
  await selector.click();
  await page.locator(".ant-select-item-option-content").getByText(driver.name, { exact: true }).click();
  const saved = page.waitForResponse(response => response.url().endsWith("/api/invitations") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON().delivery).toBe("link");
  expect(await response.json()).toMatchObject({ emailed: false, delivery: "link" });
  await expect(page.getByRole("region", { name: "Created invitation" })).toContainText("No email was sent.");
  const trigger = page.locator('[data-slot="select-trigger"]').filter({ has: selector });
  await expect(trigger.getByText("Select driver", { exact: true })).toBeVisible();
  await expect(trigger.getByText(driver.name, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create link", exact: true })).toBeDisabled();
  await page.getByRole("textbox", { name: "Email address to invite" }).fill("qa-reset@example.test");
  await selector.click();
  await page.locator(".ant-select-item-option-content").getByText(driver.name, { exact: true }).click();
  await expect(page.getByRole("button", { name: "Create link", exact: true })).toBeEnabled();
});

test("an expired driver invitation can be renewed without email and revoked from the live list", async ({ isolatedContext, seeded }) => {
  const driver = await db().driver.create({ data: { orgId: seeded.orgId, name: "QA Expired Driver", email: "contact-only@example.test" } });
  const expired = await db().invitation.create({ data: { orgId: seeded.orgId, driverId: driver.id, email: "qa-invited@example.test", role: "driver", token: `expired-${driver.id}`, expiresAt: new Date("2020-01-01") } });
  const page = await isolatedContext.newPage();
  await page.goto("/settings?tab=team");
  const access = page.getByRole("region", { name: "Driver account access" });
  await expect(access).toContainText("Invitation expired · qa-invited@example.test");
  await access.getByRole("button", { name: "Prepare new link" }).click();
  await expect(page.getByRole("textbox", { name: "Email address to invite" })).toHaveValue(expired.email);
  const saved = page.waitForResponse(response => response.url().endsWith("/api/invitations") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  const invitation = await response.json() as { id: string; link: string; emailed: boolean };
  expect(invitation.id).toBe(expired.id);
  expect(invitation.emailed).toBe(false);
  const panel = page.getByRole("region", { name: "Created invitation" });
  await expect(panel).toBeVisible();
  await expect(access).toContainText("Awaiting acceptance");
  const validate = await isolatedContext.request.get(`/api/invitations/validate?token=${expired.token}`);
  expect(await validate.json()).toMatchObject({ state: "invalid" });
  const recipient = await isolatedContext.newPage();
  const url = new URL(invitation.link);
  await recipient.goto(`${url.pathname}${url.search}`);
  await expect(recipient.getByRole("heading", { name: "You've been invited" })).toBeVisible();
  await expect(recipient.getByText(`Sign in as ${expired.email} to join.`)).toBeVisible();
  await page.getByRole("button", { name: `Revoke invitation for ${expired.email}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke invite", exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(access).toContainText("Not invited · contact-only@example.test");
});

test("a created invitation link survives a failed background refresh", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.clock.install();
  await page.goto("/settings?tab=team");
  await page.getByRole("textbox", { name: "Email address to invite" }).fill("qa-refresh@example.test");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  const link = page.getByRole("textbox", { name: "Created invitation link" });
  await expect(link).toBeVisible();
  const originalLink = await link.inputValue();
  let refuse = true;
  await page.route("**/api/invitations", async route => {
    if (refuse && route.request().method() === "GET") {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Temporary QA read failure" }) });
    } else await route.continue();
  });
  const failure = page.waitForResponse(response => response.url().endsWith("/api/invitations") && response.status() === 503);
  await page.clock.fastForward(61_000);
  await failure;
  const retryFailure = page.waitForResponse(response => response.url().endsWith("/api/invitations") && response.status() === 503);
  await page.clock.runFor(2_000);
  await retryFailure;
  await expect(page.getByRole("alert").filter({ hasText: "Could not refresh team access" })).toBeVisible();
  await expect(link).toHaveValue(originalLink);
  refuse = false;
  await page.getByRole("button", { name: "Retry refresh", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry refresh", exact: true })).toBeHidden();
  await expect(link).toHaveValue(originalLink);
  await page.route("**/api/invitations", async route => {
    if (route.request().method() === "POST") await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "This account already has access." }) });
    else await route.fallback();
  });
  await page.getByRole("textbox", { name: "Email address to invite" }).fill("qa-refused@example.test");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  await expect(page.getByText("This account already has access.", { exact: true })).toBeVisible();
  await expect(link).toHaveValue(originalLink);
});

test("switching to a driver without email clears the previous driver's address", async ({ isolatedContext, seeded }) => {
  const first = await db().driver.create({ data: { orgId: seeded.orgId, name: "QA Driver With Email", email: "qa-first@example.test" } });
  const second = await db().driver.create({ data: { orgId: seeded.orgId, name: "QA Driver Needs Email" } });
  const page = await isolatedContext.newPage();
  await page.goto("/settings?tab=team");
  await page.getByRole("combobox", { name: "Role for invited member" }).click();
  await page.locator(".ant-select-item-option-content").getByText("driver", { exact: true }).click();
  const selector = page.getByRole("combobox", { name: "Driver profile for invited member" });
  await selector.click();
  await page.locator(".ant-select-item-option-content").getByText(first.name, { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Email address to invite" })).toHaveValue(first.email!);
  await selector.click();
  await page.locator(".ant-select-item-option-content").getByText(second.name, { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Email address to invite" })).toHaveValue("");
  await expect(page.getByRole("button", { name: "Create link", exact: true })).toBeDisabled();
});

test("a successful creation keeps its link when the immediate list refresh fails", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.goto("/settings?tab=team");
  await page.getByRole("textbox", { name: "Email address to invite" }).fill("qa-read-outage@example.test");
  await page.route("**/api/invitations", async route => {
    if (route.request().method() === "GET") await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Temporary QA read failure" }) });
    else await route.continue();
  });
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not refresh team access" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Created invitation link" })).toBeVisible();
  await page.getByRole("textbox", { name: "Email address to invite" }).fill("qa-read-outage@example.test");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  await expect(page.getByRole("alertdialog", { name: "Replace this invitation link?" })).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
});

test("dismissing an older link does not unlock a second pending submission", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.goto("/settings?tab=team");
  const email = page.getByRole("textbox", { name: "Email address to invite" });
  await email.fill("qa-first-link@example.test");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Created invitation link" })).toBeVisible();
  let release: () => void = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/invitations", async route => {
    if (route.request().method() === "POST") await hold;
    await route.continue();
  });
  try {
    await email.fill("qa-second-link@example.test");
    const pending = page.waitForRequest(request => request.url().endsWith("/api/invitations") && request.method() === "POST");
    await page.getByRole("button", { name: "Create link", exact: true }).click();
    await pending;
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(page.getByRole("button", { name: "Creating…", exact: true })).toBeDisabled();
    await expect(email).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole("region", { name: "Created invitation" })).toContainText("qa-second-link@example.test");
});

test("unnumbered split loads retain the human order reference in Dispatch and Billing actions", async ({ isolatedContext, seeded }) => {
  const driver = await db().driver.create({ data: {
    orgId: seeded.orgId, name: "QA Split Label Driver", marginPercent: 25,
  } });
  const created = await isolatedContext.request.post("/api/loads", { data: {
    customerName: "QA split label broker", loadNumber: "QA-HUMAN-ORDER",
    origin: "Dallas, TX", destination: "Austin, TX", paymentMethod: "BILL",
    schemaVersion: 2, declaredVehicleCount: 2,
    vehicles: [{ vehicleInfo: "QA Toyota" }, { vehicleInfo: "QA Honda" }],
    financials: { grossRate: 100, driverPay: 0 },
  } });
  expect(created.status(), await created.text()).toBe(200);
  const { id } = await created.json() as { id: string };
  const source = await db().load.findUniqueOrThrow({ where: { id }, include: { order: true } });
  const vehicle = await db().vehicle.findFirstOrThrow({ where: { orgId: seeded.orgId, assignedLoadId: id, position: 2 } });
  const split = await isolatedContext.request.post(`/api/orders/${source.orderId}/split`, { data: {
    sourceLoadId: id, selectedVehicleIds: [vehicle.id], newDriverId: driver.id,
    expectedOrderUpdatedAt: source.order!.updatedAt.toISOString(),
    sourceAllocation: { allocatedGrossCents: 5000, driverPayCents: 0 },
    newAllocation: { allocatedGrossCents: 5000, driverPayCents: 0 },
  } });
  expect(split.status(), await split.text()).toBe(200);
  const { newLoadId } = await split.json() as { newLoadId: string };
  const page = await isolatedContext.newPage();
  await page.goto("/dispatch?mode=table&view=all");
  const row = page.getByRole("row").filter({ hasText: "QA Honda" });
  await expect(row.getByRole("button", { name: "Open load QA-HUMAN-ORDER", exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: `Open load ${newLoadId}`, exact: true })).toHaveCount(0);
  await page.goto("/billing");
  await expect(page.getByRole("button", { name: "Open load QA-HUMAN-ORDER for QA split label broker", exact: true })).toHaveCount(2);
  await expect(page.getByRole("button", { name: `Open load ${newLoadId} for QA split label broker`, exact: true })).toHaveCount(0);
});
