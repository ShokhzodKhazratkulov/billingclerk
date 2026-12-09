import { test, expect, db } from "./fixtures";

const officeReads = [
  "/api/loads", "/api/drivers", "/api/customers", "/api/audit",
  "/api/search?q=Test", "/api/org", "/api/settings/trips",
  "/api/nav/badges", "/api/inspections", "/api/jobs", "/api/fleet",
  "/api/compliance/expiring", "/api/gmail/connections", "/api/gmail/threads",
  "/api/settlements", "/api/invoices/document?loadId=example", "/api/claims",
  "/api/operations/inbox", "/api/inbox/items", "/api/trips", "/api/settings",
];
const officePages = [
  "/", "/emails", "/dispatch", "/settings", "/invoices/example", "/decisions",
  "/decisions/evidence", "/inbox", "/reports", "/billing", "/claims", "/claims/example",
  "/compliance", "/customers", "/drivers", "/external-inspections", "/fleet",
  "/fleet/performance", "/fleet/truck/example", "/fleet/work-orders/example/print",
  "/inspections/example", "/jobs", "/safety/accidents", "/safety/drug-alcohol",
  "/safety/insurance", "/safety/roadside", "/settlements", "/settlements/example/statement",
  "/trips", "/trips/example",
];

test.beforeEach(async ({ seeded }) => {
  const driver = await db().driver.findFirstOrThrow({
    where: { orgId: seeded.orgId, name: "Test Driver" },
  });
  await db().userOrganization.update({
    where: { userId_orgId: { userId: seeded.userId, orgId: seeded.orgId } },
    data: { role: "driver", driverId: driver.id },
  });
  // Metadata only: no provider credentials, messages, or external Gmail calls.
  await db().gmailConnection.create({
    data: {
      orgId: seeded.orgId, googleAccountId: seeded.userId,
      emailAddress: seeded.email, scopes: "gmail.readonly",
      connectedByUserId: seeded.userId, status: "Active", accessMode: "Everyone",
    },
  });
});

test("driver cannot read office APIs while own native records remain usable", async ({ isolatedContext, seeded }) => {
  const me = await isolatedContext.request.get("/api/me");
  expect(me.status()).toBe(200);
  expect(await me.json()).toMatchObject({ role: "driver", email: seeded.email });
  for (const path of officeReads) {
    const response = await isolatedContext.request.get(path);
    expect.soft(response.status(), path).toBe(403);
  }
  for (const path of ["/api/loads", "/api/customers", "/api/drivers", "/api/upload"]) {
    const response = await isolatedContext.request.post(path, { data: {} });
    expect.soft(response.status(), `POST ${path}`).toBe(403);
  }
  const bootstrap = await isolatedContext.request.get("/api/mobile/v1/bootstrap");
  expect(bootstrap.status()).toBe(200);
  const identity = await bootstrap.json();
  expect(identity).toMatchObject({ role: "driver", user: { name: "Test Driver" }, driverId: expect.any(String) });
  // Withhold a real sibling load from this driver; native reads must remain own-only.
  const other = await db().load.findFirstOrThrow({ where: { orgId: seeded.orgId } });
  await db().load.update({ where: { id: other.id }, data: { driverId: null } });
  const ownResponse = await isolatedContext.request.get("/api/mobile/v1/loads");
  expect(ownResponse.status()).toBe(200);
  const { loads } = await ownResponse.json();
  expect(loads.length).toBeGreaterThan(0);
  expect(loads.some((load: { id: string }) => load.id === other.id)).toBe(false);
  for (const load of loads) {
    expect(load.grossRateCents).toBeNull();
    expect(load.paidAmountCents).toBeNull();
    const row = await db().load.findUniqueOrThrow({ where: { id: load.id }, select: { orgId: true, driverId: true } });
    expect(row).toEqual({ orgId: seeded.orgId, driverId: identity.driverId });
  }
  expect((await isolatedContext.request.get("/api/organizations")).status()).toBe(200);
});

test("every office page redirects a signed-in driver before returning the TMS", async ({ isolatedContext }) => {
  test.setTimeout(60_000);
  const page = await isolatedContext.newPage();
  for (const path of officePages) {
    const response = await isolatedContext.request.get(path);
    expect(response.status(), path).toBe(200);
    const html = await response.text();
    expect(html, path).not.toContain("Acme Freight");
    // Next may stream its redirect in HTML; an HTTP client does not execute it.
    await page.goto(path);
    await expect(page).toHaveURL(/\/driver$/);
    await expect(page.getByRole("heading", { name: "Use the Haulspan mobile app" })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
  }
});

test("driver office URLs show native guidance and safe account actions without office controls", async ({ isolatedContext, seeded }) => {
  const page = await isolatedContext.newPage();
  for (const path of ["/", "/emails", "/dispatch", "/settings", "/invoices/example"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/driver$/);
    await expect(page.getByRole("heading", { name: "Use the Haulspan mobile app" })).toBeVisible();
    await expect(page.getByText(`Signed in as ${seeded.email}`)).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New Load", exact: true })).toHaveCount(0);
  }
  // A refused sign-out must not claim success or strand the only account action.
  await page.route("**/api/auth/sign-out", (route) => route.fulfill({ status: 500, contentType: "application/json", body: '{"message":"Synthetic sign-out refusal"}' }));
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Could not sign out. Please try again.");
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
  await page.unroute("**/api/auth/sign-out");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await isolatedContext.request.get("/api/me")).status()).toBe(401);
});

test("fresh role checks preserve office readers and revoke a downgraded or suspended member", async ({ isolatedContext, seeded }) => {
  const where = { userId_orgId: { userId: seeded.userId, orgId: seeded.orgId } };
  const { driverId } = await db().userOrganization.findUniqueOrThrow({ where });
  for (const role of ["owner", "admin", "dispatcher", "accountant", "readonly"]) {
    await db().userOrganization.update({ where, data: { role, driverId: null } });
    for (const path of ["/api/loads", "/api/customers", "/api/drivers", "/api/gmail/connections"]) {
      expect((await isolatedContext.request.get(path)).status(), `${role} ${path}`).toBe(200);
    }
  }
  expect((await isolatedContext.request.get("/api/settlements")).status()).toBe(403); // readonly still has its finer limits
  await db().userOrganization.update({ where, data: { role: "driver", driverId } });
  expect((await isolatedContext.request.get("/api/loads")).status()).toBe(403);
  expect((await isolatedContext.request.get("/api/mobile/v1/bootstrap")).status()).toBe(200);
  await db().userOrganization.update({ where, data: { status: "suspended" } });
  expect((await isolatedContext.request.get("/api/loads")).status()).toBe(403);
  expect((await isolatedContext.request.get("/api/mobile/v1/bootstrap")).status()).toBe(403);
});

test("the selected company determines office access and switching clears the old surface", async ({ isolatedContext, seeded }) => {
  const other = await db().organization.create({ data: { name: `Office ${seeded.orgId}` } });
  try {
    await db().userOrganization.create({ data: { orgId: other.id, userId: seeded.userId, role: "owner", status: "active" } });
    const page = await isolatedContext.newPage();
    await page.goto("/driver");
    await expect(page.getByRole("heading", { name: "Use the Haulspan mobile app" })).toBeVisible();
    await page.getByRole("button", { name: /Switch company/ }).click();
    await page.getByRole("menuitem").filter({ hasText: other.name }).click();
    await expect(page).toHaveURL(/\/$/);
    expect((await isolatedContext.request.get("/api/loads")).status()).toBe(200);
    const me = await isolatedContext.request.get("/api/me");
    expect(await me.json()).toMatchObject({ role: "owner" });
    // Switch back through the real endpoint while keeping the same valid session.
    expect((await isolatedContext.request.post("/api/organizations", { data: { orgId: seeded.orgId } })).status()).toBe(200);
    expect((await isolatedContext.request.get("/api/loads")).status()).toBe(403);
    await page.goto("/dispatch");
    await expect(page).toHaveURL(/\/driver$/);
    await expect(page.getByRole("navigation")).toHaveCount(0);
  } finally {
    await db().userOrganization.deleteMany({ where: { orgId: other.id } });
    await db().organization.delete({ where: { id: other.id } });
  }
});

test("mailbox settings reject Driver grants and exclude Drivers from eligible users", async ({ isolatedContext, seeded }) => {
  const where = { userId_orgId: { userId: seeded.userId, orgId: seeded.orgId } };
  const { driverId } = await db().userOrganization.findUniqueOrThrow({ where });
  await db().userOrganization.update({ where, data: { role: "owner", driverId: null } });
  const driverUser = await db().user.create({ data: { email: `driver-${seeded.email}`, name: "Driver grant target", emailVerified: true } });
  try {
    await db().userOrganization.create({ data: { orgId: seeded.orgId, userId: driverUser.id, role: "driver", status: "active", driverId } });
    const connection = await db().gmailConnection.findFirstOrThrow({ where: { orgId: seeded.orgId } });
    const url = `/api/gmail/connections/${connection.id}/settings`;
    const settingsResponse = await isolatedContext.request.get(url);
    expect(settingsResponse.status()).toBe(200);
    const settings = await settingsResponse.json();
    expect(settings.eligibleUsers.some((user: { id: string }) => user.id === driverUser.id)).toBe(false);
    expect(settings.eligibleUsers.some((user: { id: string }) => user.id === seeded.userId)).toBe(true);
    const patch = {
      settingsVersion: settings.settingsVersion, accessMode: "Users",
      userGrants: [driverUser.id], roleGrants: [], signatureHtml: null, signatureEnabled: false,
      signatureOnNew: true, signatureOnReply: true, intakeMode: "AllExcept", intakeLabelIds: [],
      sendConfirmationMode: "Never", replyCcMode: "Never",
    };
    const userGrant = await isolatedContext.request.patch(url, { data: patch });
    expect(userGrant.status()).toBe(400);
    expect(await userGrant.json()).toMatchObject({ code: "invalid_users", invalidUserIds: [driverUser.id] });
    const roleGrant = await isolatedContext.request.patch(url, { data: { ...patch, accessMode: "Roles", userGrants: [], roleGrants: ["driver"] } });
    expect(roleGrant.status()).toBe(400);
    const unchanged = await db().gmailConnection.findUniqueOrThrow({ where: { id: connection.id } });
    expect(unchanged.settingsVersion).toBe(settings.settingsVersion);
    expect(unchanged.accessMode).toBe("Everyone");
    const officeGrant = await isolatedContext.request.patch(url, { data: { ...patch, userGrants: [seeded.userId] } });
    expect(officeGrant.status()).toBe(200);
  } finally {
    await db().userOrganization.deleteMany({ where: { userId: driverUser.id } });
    await db().user.delete({ where: { id: driverUser.id } });
  }
});
