/**
 * Dark-mode wiring E2E (Phase 0b) — pins that the theme toggle actually flips
 * the app, not just its own button state:
 *   1. Account menu exposes the Light/Dark/System control (aria-pressed marks
 *      the active choice).
 *   2. Picking Dark puts the `dark` class on <html> (the single mechanism every
 *      token, chart color, and map marker keys on) and persists across reload
 *      (next-themes localStorage).
 *   3. Picking Light removes it — no stuck dark state.
 *
 * Scope guard: exhaustive per-route dark QA is deliberately deferred to Phase
 * 2b; this spec only proves the WIRING (class on/off + persistence).
 */
import { test, expect } from "@playwright/test";

function visibleAccountMenu(page: import("@playwright/test").Page) {
  return page.locator(".ant-dropdown:visible");
}

test.describe("Theme toggle wiring", () => {
  test("Dark sets html.dark, survives reload; Light clears it", async ({ page }) => {
    await page.goto("/");
    const html = page.locator("html");

    // The theme controls live inside the account-menu dropdown (role=menu), so
    // they expose as menuitemradio, not button.
    await page.getByRole("button", { name: "Account menu" }).click();
    const darkMenu = visibleAccountMenu(page);
    await expect(darkMenu).toBeVisible();
    const darkOption = darkMenu.getByRole("menuitemradio", {
      name: "Dark",
      exact: true,
    });
    await darkOption.click();
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(darkOption).toHaveAttribute("aria-checked", "true");

    // Persistence: next-themes stores the choice; a fresh load must come back dark.
    await page.reload();
    await expect(html).toHaveClass(/\bdark\b/);

    // And back: Light clears the class (leave the tenant in light mode for the
    // rest of the suite — specs share one storageState).
    await page.getByRole("button", { name: "Account menu" }).click();
    const lightMenu = visibleAccountMenu(page);
    await expect(lightMenu).toBeVisible();
    await lightMenu
      .getByRole("menuitemradio", { name: "Light", exact: true })
      .click();
    await expect(html).not.toHaveClass(/\bdark\b/);
    await page.reload();
    await expect(html).not.toHaveClass(/\bdark\b/);
  });
});
