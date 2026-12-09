import { test, expect, db } from "./fixtures";

test("an identity outage withholds office controls and offers a working retry", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.route("**/api/me", (route) => route.fulfill({
    status: 503, contentType: "application/json", body: '{"error":"Synthetic identity outage"}',
  }));
  await page.goto("/customers");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("We could not check your access. Please try again.");
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
  await page.unroute("**/api/me");
  let releaseRetry!: () => void;
  const retryGate = new Promise<void>((resolve) => { releaseRetry = resolve; });
  await page.route("**/api/me", async (route) => { await retryGate; await route.continue(); });
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("button", { name: "Trying again…", exact: true })).toBeDisabled();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("We could not check your access. Please try again.");
  await expect(page.getByRole("navigation")).toHaveCount(0);
  releaseRetry();
  await expect(page.getByRole("heading", { name: "Contact Book", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation").first()).toBeVisible();
});

test("a Driver identity received after page authorization has a usable account landing", async ({ isolatedContext, seeded }) => {
  const page = await isolatedContext.newPage();
  await page.route("**/api/me", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ email: seeded.email, role: "driver", name: "Test Driver" }),
  }));
  await page.goto("/customers");
  await expect(page.getByRole("heading", { name: "Use the Haulspan mobile app" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Contact Book", exact: true })).toHaveCount(0);
});

test("an expired session preserves the requested page and query through login", async ({ isolatedContext, seeded }) => {
  await db().session.deleteMany({ where: { userId: seeded.userId } });
  // The proxy must overwrite a caller-supplied destination header.
  await isolatedContext.setExtraHTTPHeaders({ "x-haulspan-return-to": "https://example.invalid/" });
  const page = await isolatedContext.newPage();
  const destination = "/dispatch?status=assigned&driver=example";
  await page.goto(destination);
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("next") === destination);
});
