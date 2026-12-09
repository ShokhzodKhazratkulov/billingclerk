import { expect, test } from "@playwright/test";

const LEGACY_PUBLIC_NAME =
  /Billing Clerk|BillingClerk|Decklane|DeckTally|Axlespan|Vinspan|Exago TMS/u;

test("login presents the approved static Haulspan identity", async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();

  await page.goto("/login");
  await expect(page).toHaveTitle("Sign in · Haulspan Command");
  await expect(page.getByRole("heading", { name: "Haulspan" })).toBeVisible();
  await expect(page.getByText("Car-haul operations", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Every vehicle, from pickup to payment.", { exact: true })
  ).toBeVisible();
  await expect(page.getByText("by Exadot", { exact: true })).toBeVisible();
  await expect(page.locator('img[src*="haulspan-mark"]')).toBeVisible();
  await expect(page.locator("body")).not.toContainText(LEGACY_PUBLIC_NAME);

  await context.close();
});

test("authenticated web shell uses Haulspan Command metadata and navigation", async ({
  page,
}) => {
  await page.goto("/dispatch?mode=table");

  await expect(page).toHaveTitle("Dispatch · Haulspan Command");
  const dashboardLink = page.getByLabel("Haulspan Command dashboard");
  await expect(dashboardLink).toBeVisible();
  await expect(dashboardLink.locator("img")).toHaveAttribute(
    "src",
    /haulspan-mark\.svg/
  );
  await expect(dashboardLink.locator("img")).not.toHaveAttribute("src", /inverse/);
  await expect(page.locator("body")).not.toContainText(LEGACY_PUBLIC_NAME);
});

test("mobile navigation names and renders the Haulspan Command chassis", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dispatch?mode=table");
  await page.getByRole("button", { name: "Open navigation menu" }).click();

  const drawer = page.getByRole("dialog", { name: "Haulspan Command navigation" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText("Haulspan", { exact: true })).toBeVisible();
  await expect(drawer.locator('img[src*="haulspan-mark"]')).toHaveAttribute(
    "src",
    /haulspan-mark\.svg/
  );
  await expect(drawer.locator('img[src*="haulspan-mark"]')).not.toHaveAttribute(
    "src",
    /inverse/
  );
  await expect(drawer).toHaveCSS("background-color", "rgb(11, 18, 32)");
});
