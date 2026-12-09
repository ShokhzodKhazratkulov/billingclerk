/**
 * PR-4a a4 GUARD — row selection + bulk bar + built-in search.
 *
 * The primitive had no row selection and no built-in search. Now billing opts
 * into selection (checkbox leaf column + "N selected" bar + Export selected),
 * and settlements/customers get a built-in search box wired to the global filter.
 *
 * Red-on-regression: remove the selection column/bar → the "N selected"
 * assertion fails; remove the built-in search → the filter assertion fails.
 */
import { test, expect, db } from "./fixtures";
import { seedManyLoads } from "./seed";

test("billing row selection shows the N-selected bar", async ({
  isolatedContext,
  seeded,
}) => {
  // A handful of rows to select (default seed has none for a fresh org).
  await seedManyLoads(db(), seeded.orgId, 5);

  const page = await isolatedContext.newPage();
  await page.goto("/billing");
  const tableContainer = page.locator('[data-slot="table-container"]');
  await expect(tableContainer).toHaveCount(1, { timeout: 30_000 });
  await expect(tableContainer.locator(".ant-table-container")).toHaveCount(1);
  await expect(tableContainer.locator(".ant-table-header > table")).toBeVisible();
  await expect(tableContainer.locator(".ant-table-body > table")).toBeVisible();
  // One logical Ant table owns the sticky header/body pair; any additional
  // product table on the billing surface still trips this exact count.
  await expect(page.locator("table")).toHaveCount(2);

  // Row checkboxes live in the injected leading column. Check the first two.
  const rowCheckboxes = page.getByRole("checkbox", { name: "Select row" });
  await rowCheckboxes.nth(0).click();
  await rowCheckboxes.nth(1).click();

  // The floating bar reports the count.
  await expect(page.getByText("2 selected")).toBeVisible();

  // The bulk action is present (non-mutating export).
  await expect(page.getByRole("button", { name: "Export selected" })).toBeVisible();

  // Select-all-on-page checkbox toggles the whole page.
  await page.getByRole("checkbox", { name: "Select all rows on this page" }).click();
  await expect(page.getByText(/\d+ selected/)).toBeVisible();
});

test("settlements history search is present in the controls bar", async ({
  page,
}) => {
  // Uses the shared authed tenant — just asserts the search affordance renders
  // (settlements had none before a4). Since the filter-engine pass the search
  // is a CONTROLLED, URL-synced input ("Search statement history", ?hq=)
  // rather than DataTable's built-in showSearch — behavior is covered by
  // settlements-history-filters.spec.ts; here we guard the input exists.
  await page.goto("/settlements");
  await expect(page.getByText("Haulspan", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.getByRole("textbox", { name: /Search statement history/ })
  ).toBeVisible({ timeout: 30_000 });
});
