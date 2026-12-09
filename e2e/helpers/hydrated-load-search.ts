import { expect, type Locator, type Page } from "@playwright/test";

/** Visible SSR controls can precede React's event handlers. Prove that Search
 * updates its URL state before a geometry fixture edits React-owned DOM. */
export async function hydratedLoadSearch(page: Page): Promise<Locator> {
  const search = page.getByRole("textbox", { name: "Search loads" });
  await expect(search).toBeVisible({ timeout: 30_000 });
  const originalQuery = new URL(page.url()).searchParams.get("q") ?? "";
  const probe = "e2e-shell-geometry-ready";

  await expect(async () => {
    await search.fill("");
    await search.fill(probe);
    await expect(page).toHaveURL((url) => url.searchParams.get("q") === probe, { timeout: 1000 });
  }).toPass({ timeout: 30_000, intervals: [100, 250] });

  await search.fill(originalQuery);
  await expect(page).toHaveURL((url) => (url.searchParams.get("q") ?? "") === originalQuery);
  return search;
}
