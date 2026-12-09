import { expect, type Page } from "@playwright/test";
import {
  mockTmaApis,
  TMA_FIXTURE_NOW,
  type ApiRecorder,
  type MockTmaApiOptions,
} from "./tma-ui-api";
import {
  harnessSnapshot,
  installBrowserInstrumentation,
  installTelegram,
} from "./tma-ui-harness";

export async function openWithLateTelegram(
  page: Page,
  options?: MockTmaApiOptions
): Promise<ApiRecorder> {
  await page.clock.setFixedTime(new Date(TMA_FIXTURE_NOW));
  await installBrowserInstrumentation(page);
  const recorder = await mockTmaApis(page, options);
  await page.route("**/telegram-web-app.js*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: "",
    })
  );

  await page.goto("/tma", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".tma-root")).toBeVisible();
  await expect(
    page.locator(".tma-root [aria-hidden='true']").first()
  ).toBeAttached();

  // Observe an application read while the SDK is absent before installing it.
  await expect
    .poll(
      async () => (await harnessSnapshot(page)).telegramMissesBeforeInstall
    )
    .toBeGreaterThan(0);
  await installTelegram(page, "dark");
  // Home is the Today agenda, not a load list — the first thing on screen
  // answers "what do I do next". "Now" is its lead section.
  await expect(page.getByRole("heading", { name: /^Now/ })).toBeVisible();
  return recorder;
}

/**
 * Audit the rendered hit box, not the presence of a utility class. The label
 * in each result makes a failure actionable in CI.
 */
export async function expectTokenSizedTouchTargets(
  page: Page,
  context: string
): Promise<void> {
  const undersized = await page.locator(".tma-root").evaluate((root) => {
    const selector = [
      "button",
      "a[href]",
      "input:not([type='hidden'])",
      "select",
      "textarea",
      "summary",
      "[role='button']",
      "[role='slider']",
    ].join(",");
    return [...root.querySelectorAll<HTMLElement>(selector)]
      .filter((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return (
          !element.closest("[aria-hidden='true']") &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          rect.width > 0 &&
          rect.height > 0
        );
      })
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const labels =
          element instanceof HTMLInputElement ? element.labels : null;
        const name = (
          element.getAttribute("aria-label") ??
          labels?.[0]?.textContent ??
          element.textContent ??
          element.tagName
        )
          .trim()
          .replace(/\s+/gu, " ")
          .slice(0, 80);
        return {
          height: Math.round(rect.height * 10) / 10,
          name,
          tag: element.tagName.toLowerCase(),
          width: Math.round(rect.width * 10) / 10,
        };
      })
      .filter(({ height, width }) => height < 43.5 || width < 43.5);
  });

  expect(undersized, `${context} has undersized touch targets`).toEqual([]);
}
