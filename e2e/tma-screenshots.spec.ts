/**
 * Reproducible visual QA captures for the TMA phase PRs.
 *
 * Phase 0's screenshots were produced ad hoc, so re-capturing them meant
 * reconstructing the setup by hand. This spec pins the method instead: same
 * viewport, same fixtures, same fixed clock, same settle time, so a later
 * phase's "after" images are genuinely comparable to an earlier phase's.
 *
 * Not part of the assertion lanes — run explicitly:
 *   npx playwright test --config playwright.tma.config.ts tma-screenshots
 *
 * Dark captures are driven ONLY by the Telegram colorScheme while the browser
 * preference stays light, which proves the app follows the host theme rather
 * than the host website's.
 */

import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import sharp from "sharp";
import { join } from "node:path";
import { mockTmaApis, TMA_FIXTURE_NOW } from "./tma-ui-api";
import { installBrowserInstrumentation, installTelegram } from "./tma-ui-harness";

const OUT_DIR = join(process.cwd(), "docs/tma/screenshots/phase-3");
const VIEWPORT = { width: 390, height: 844 };

/** Beyond the 220ms screen-motion token, so captures show settled UI rather
 *  than a frame mid-fade. */
const SETTLE_MS = 400;

async function boot(page: Page, scheme: "light" | "dark") {
  await page.setViewportSize(VIEWPORT);
  await page.clock.setFixedTime(new Date(TMA_FIXTURE_NOW));
  await installBrowserInstrumentation(page);
  await mockTmaApis(page);
  await page.route("**/telegram-web-app.js*", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: "" })
  );
  await page.goto("/tma", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".tma-root")).toBeVisible();
  await installTelegram(page, scheme);
  // Home is the Today agenda; "Now" is its lead section.
  await expect(page.getByRole("heading", { name: /^Now/ })).toBeVisible();
}

async function shoot(page: Page, name: string) {
  await page.waitForTimeout(SETTLE_MS);
  // Playwright only emits png|jpeg, so capture PNG and convert. Lossless WebP
  // matches the Phase 0 captures: pixel-exact comparison without carrying
  // multi-megabyte PNGs in git history.
  const png = await page.screenshot({ fullPage: true, type: "png" });
  await sharp(png)
    .webp({ lossless: true })
    .toFile(join(OUT_DIR, `${name}.webp`));
}

for (const scheme of ["light", "dark"] as const) {
  test(`captures every TMA screen in ${scheme}`, async ({ page }) => {
    await mkdir(OUT_DIR, { recursive: true });
    await boot(page, scheme);

    await shoot(page, `${scheme}-today`);

    // Root screens first, while the tab bar is on screen. Load detail is a
    // sub-screen that hides the tabs, and this is a single-URL Mini App, so
    // browser back does not restore them — capture order avoids needing it.
    await page.getByRole("button", { name: "My loads tab" }).click();
    await expect(page.getByRole("tablist", { name: "Load pipeline" })).toBeVisible();
    await shoot(page, `${scheme}-loads`);

    await page.getByRole("button", { name: "Settlement tab" }).click();
    await expect(page.getByRole("heading", { name: "Statement" })).toBeVisible();
    await shoot(page, `${scheme}-settlement`);

    await page.getByRole("button", { name: "Profile tab" }).click();
    await expect(page.getByText("Carrier")).toBeVisible();
    await shoot(page, `${scheme}-profile`);

    await page.getByRole("button", { name: "Today tab" }).click();
    await expect(page.getByRole("heading", { name: /^Now/ })).toBeVisible();

    // Target a load the API mock serves detail for, rather than whichever card
    // the agenda happens to rank first.
    await page.getByRole("button", { name: "Open Load BC-4001" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await shoot(page, `${scheme}-load-detail`);
  });
}
