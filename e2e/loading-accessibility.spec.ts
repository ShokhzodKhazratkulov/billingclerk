import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "./fixtures";

const loadingStates = [
  { path: "/dispatch?mode=table", api: "/api/loads", label: "Loading dispatch data" },
  { path: "/dispatch?mode=week", api: "/api/loadboard-roster", label: "Loading week board" },
  { path: "/settings?tab=notifications", api: "/api/settings/automations", label: "Loading automations" },
] as const;

for (const state of loadingStates) {
  test(`${state.label} remains accessible while its request is pending`, async ({ isolatedContext }) => {
    const page = await isolatedContext.newPage();
    let releaseResponse!: () => void;
    const pendingResponse = new Promise<void>((resolve) => { releaseResponse = resolve; });
    await page.route(`**${state.api}`, async (route) => {
      await pendingResponse;
      await route.continue();
    });
    try {
      await page.goto(state.path, { waitUntil: "domcontentloaded" });
      const loading = page.getByLabel(state.label, { exact: true });
      await expect(loading).toBeAttached();
      expect(await loading.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(0);
      await expect(loading).toBeVisible();
      const results = await new AxeBuilder({ page })
        .include(`[aria-label="${state.label}"]`)
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(results.violations).toEqual([]);
      await expect(page.getByRole("status", { name: state.label, exact: true })).toBeVisible();
      releaseResponse();
      await expect(loading).toHaveCount(0);
    } finally {
      releaseResponse();
      await page.unrouteAll({ behavior: "wait" });
      await page.close();
    }
  });
}
