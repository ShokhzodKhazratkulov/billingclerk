/**
 * Phase 2b stage 2 — EXHAUSTIVE dark-mode QA capture harness (one-off tool).
 *
 * This is NOT a regression assertion spec. It drives every core route in BOTH
 * themes and writes full-page screenshots to a scratchpad dir so a human (the
 * agent) can eyeball light-vs-dark pairs and hunt contrast/island/tint bugs.
 * The theme-toggle.spec.ts (wiring) + axe.spec.ts (a11y) are the standing
 * guards; this is the visual sweep the plan deferred to exactly this moment.
 *
 * SKIPPED BY DEFAULT: it's a capture tool, not a gate — it makes no assertions,
 * so it would only slow CI. Run it on demand with:
 *   npx playwright test dark-qa --grep-invert @never    // (nothing) — see below
 * Practically, flip DARK_QA=1 to enable:
 *   DARK_QA=1 npx playwright test dark-qa
 *
 * Theme is set BEFORE first paint via an init script writing next-themes'
 * localStorage key ("theme") + pre-applying the .dark class on <html>, so we
 * never capture a light→dark flash.
 */
import { test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";

const ENABLED = process.env.DARK_QA === "1";

// Screenshots land here; override per run (e.g. a session scratchpad) via env.
const OUT = process.env.DARK_QA_OUT ?? "test-results/darkqa";

type Theme = "light" | "dark";
type Viewport = "desktop" | "mobile";

/** Routes to sweep. `label` becomes the screenshot basename. */
const ROUTES: Array<{ path: string; label: string; auth: boolean }> = [
  { path: "/", label: "dashboard", auth: true },
  { path: "/dispatch", label: "dispatch", auth: true },
  { path: "/dispatch?mode=board", label: "dispatch-board", auth: true },
  { path: "/dispatch?mode=week", label: "dispatch-week", auth: true },
  { path: "/billing", label: "billing", auth: true },
  { path: "/billing?tab=payments", label: "billing-payments", auth: true },
  { path: "/billing?tab=customers", label: "billing-customers", auth: true },
  { path: "/emails", label: "emails", auth: true },
  { path: "/agents", label: "agents", auth: true },
  { path: "/customers", label: "customers", auth: true },
  { path: "/drivers", label: "drivers", auth: true },
  { path: "/settlements", label: "settlements", auth: true },
  { path: "/reports", label: "reports", auth: true },
  { path: "/compliance", label: "compliance", auth: true },
  { path: "/jobs", label: "jobs", auth: true },
  { path: "/settings", label: "settings", auth: true },
  { path: "/settings?tab=team", label: "settings-team", auth: true },
  { path: "/settings?tab=api", label: "settings-api", auth: true },
  { path: "/login", label: "login", auth: false },
];

/**
 * Pre-seed next-themes before ANY app JS runs: set the localStorage key it
 * reads on mount AND pre-apply the class on <html> so the first paint is already
 * in the target theme (no flash, and charts/map that read getComputedStyle at
 * mount see the right vars). next-themes' default storageKey is "theme".
 */
async function primeTheme(page: Page, theme: Theme) {
  await page.addInitScript((t: string) => {
    try {
      localStorage.setItem("theme", t);
    } catch {
      /* storage may be unavailable pre-navigation; the class below still wins */
    }
    const el = document.documentElement;
    el.classList.remove("light", "dark");
    el.classList.add(t);
    el.style.colorScheme = t;
  }, theme);
}

/** Let the authed shell mount + client queries settle so we shoot real content. */
async function settle(page: Page, auth: boolean) {
  if (auth) {
    // App-shell brand proves we passed auth and the shell mounted.
    await page
      .getByText("Haulspan", { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: 30_000 })
      .catch(() => {});
  }
  await page.waitForLoadState("networkidle").catch(() => {});
  // A short settle for chart/map animation + late layout.
  await page.waitForTimeout(700);
}

for (const viewport of ["desktop", "mobile"] as Viewport[]) {
  for (const theme of ["light", "dark"] as Theme[]) {
    for (const route of ROUTES) {
      test(`[${viewport}/${theme}] ${route.label}`, async ({ page }) => {
        test.skip(!ENABLED, "capture tool — set DARK_QA=1 to run");
        mkdirSync(OUT, { recursive: true });
        await page.setViewportSize(
          viewport === "mobile"
            ? { width: 390, height: 844 }
            : { width: 1440, height: 1000 }
        );
        await primeTheme(page, theme);
        await page.goto(route.path, { waitUntil: "domcontentloaded" });
        await settle(page, route.auth);
        await page.screenshot({
          path: `${OUT}/${route.label}-${viewport}-${theme}.png`,
          fullPage: true,
        });
      });
    }
  }
}

// ── Interactive dark captures: one open drawer + one open dropdown ──
test("[dark] dispatch load-drawer open", async ({ page }) => {
  test.skip(!ENABLED, "capture tool — set DARK_QA=1 to run");
  mkdirSync(OUT, { recursive: true });
  await primeTheme(page, "dark");
  // ?mode=table: dispatch defaults to Week for fresh sessions since the
  // last-used-mode preference shipped; this capture needs table rows.
  await page.goto("/dispatch?mode=table", { waitUntil: "domcontentloaded" });
  await settle(page, true);
  // Rows are clickable <tr class="group/row cursor-pointer">. Click the BROKER
  // cell text (first cell) — NOT the row generically, whose Driver/Status cells
  // hold their own comboboxes that would swallow the click and open a menu
  // instead of the drawer.
  const row = page.locator("tr.cursor-pointer").first();
  await row.getByText(/^L-/).first().click({ timeout: 15_000 }).catch(async () => {
    await row.locator("td").first().click({ timeout: 5_000 }).catch(() => {});
  });
  // The drawer is a dialog/sheet; give it a beat to slide + fetch detail.
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/dispatch-drawer-dark.png`, fullPage: true });
});

test("[dark] account menu dropdown open", async ({ page }) => {
  test.skip(!ENABLED, "capture tool — set DARK_QA=1 to run");
  mkdirSync(OUT, { recursive: true });
  await primeTheme(page, "dark");
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await settle(page, true);
  await page.getByRole("button", { name: "Account menu" }).click({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/account-menu-dark.png`, fullPage: true });
});
