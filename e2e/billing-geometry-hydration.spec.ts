import { expect, test } from "@playwright/test";
import { hydratedLoadSearch } from "./helpers/hydrated-load-search";

test("Billing geometry fixture waits for working Search when scripts arrive after SSR", async ({ page }) => {
  let releaseScripts: () => void = () => {};
  const scriptsReady = new Promise<void>((resolve) => { releaseScripts = resolve; });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(/\/_next\/static\/.*\.js(?:\?|$)/, async (route) => {
    await scriptsReady;
    await route.continue();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await page.goto("/billing", { waitUntil: "commit" });
    // Identity must hydrate before the office shell becomes available.
    await expect(page.getByRole("status")).toHaveText("Checking access…");
    await expect(page.getByRole("textbox", { name: "Search loads" })).toHaveCount(0);
    releaseTimer = setTimeout(releaseScripts, 250);
    const search = await hydratedLoadSearch(page);
    const toolbar = search.locator("xpath=ancestor::nav[1]");
    await page.locator("#main-content > :last-child").evaluate((root) => {
      const spacer = document.createElement("div");
      spacer.dataset.e2ePageScrollSpacer = "true";
      spacer.setAttribute("aria-hidden", "true");
      spacer.style.height = "1600px";
      root.append(spacer);
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
    const geometry = await toolbar.evaluate((element) => {
      const header = document.querySelector("header.ant-layout-header");
      if (!header) throw new Error("AppShell Header is missing");
      return {
        connected: element.isConnected,
        position: getComputedStyle(element).position,
        headerBottom: header.getBoundingClientRect().bottom,
        toolbarTop: element.getBoundingClientRect().top,
      };
    });
    expect(geometry.connected).toBe(true);
    expect(geometry.position).toBe("sticky");
    expect(Math.abs(geometry.toolbarTop - geometry.headerBottom)).toBeLessThanOrEqual(2);
    await expect(page.locator("[data-e2e-page-scroll-spacer]")).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    if (releaseTimer) clearTimeout(releaseTimer);
    releaseScripts();
  }
});
