import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext } from "@playwright/test";
import { test, expect } from "./fixtures";

async function chartBundlePath(context: BrowserContext) {
  const discovery = await context.newPage();
  try {
    const [response] = await Promise.all([
      discovery.waitForResponse(async (response) =>
        response.request().resourceType() === "script" &&
        new URL(response.url()).pathname.startsWith("/_next/static/") &&
        (await response.text()).includes("Computing revenue trend")
      ),
      discovery.goto("/", { waitUntil: "domcontentloaded" }),
    ]);
    return new URL(response.url()).pathname;
  } finally {
    await discovery.close();
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const phase of ["bundle", "data"] as const) {
    test(`Revenue chart ${phase} loading preserves contrast in ${theme} mode`, async ({ isolatedContext }, testInfo) => {
      const page = await isolatedContext.newPage();
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
      await page.addInitScript((value) => { localStorage.setItem("theme", value); }, theme);
      let release: () => void = () => {};
      const pending = new Promise<void>((resolve) => { release = resolve; });
      let heldChartBundles = 0;
      // Discover the active server's chart module through normal browser traffic.
      // Intercepting and route.fetch-ing every script adds a second HTTP client
      // to authentication/hydration; CI observed that client's socket reset.
      // A separate page also supports next dev without assuming production hashes.
      const chartPath = phase === "bundle" ? await chartBundlePath(isolatedContext) : null;
      const request = chartPath
        ? (url: URL) => url.pathname === chartPath
        : "**/api/analytics/revenue";
      await page.route(request, async (route) => {
        if (phase === "bundle") heldChartBundles++;
        await pending;
        await route.continue();
      });
      try {
        await page.goto("/", { waitUntil: phase === "bundle" ? "commit" : "domcontentloaded" });
        const label = phase === "bundle" ? "Loading chart…" : "Computing revenue trend…";
        const message = page.getByText(label, { exact: true });
        await expect(message).toBeVisible();
        if (phase === "bundle") await expect.poll(() => heldChartBundles).toBeGreaterThan(0);
        await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
        // Sample the rendered loader at the pulse's faintest frame. Holding the
        // real request keeps both transient states reachable on every run.
        const rendered = await message.evaluate((element) => {
          const container = element.parentElement;
          if (!container) throw new Error("Chart loading container is missing");
          for (const animation of container.getAnimations({ subtree: true })) {
            const duration = animation.effect?.getTiming().duration;
            if (typeof duration === "number") {
              animation.pause();
              animation.currentTime = duration / 2;
            }
          }
          return {
            textColor: getComputedStyle(element).color,
            containerBackground: getComputedStyle(container).backgroundColor,
            containerOpacity: getComputedStyle(container).opacity,
          };
        });
        const results = await new AxeBuilder({ page })
          .include(".h-\\[280px\\]")
          .withTags(["wcag2a", "wcag2aa"])
          .analyze();
        await testInfo.attach("chart-loading-contrast.json", {
          body: JSON.stringify({ theme, phase, rendered, violations: results.violations }, null, 2),
          contentType: "application/json",
        });
        expect(results.violations).toEqual([]);
        await expect(page.getByRole("status", { name: label, exact: true })).toBeVisible();
        release();
        await expect(message).toHaveCount(0);
      } finally {
        release();
        await page.unrouteAll({ behavior: "wait" });
        await page.close();
      }
    });
  }
}
