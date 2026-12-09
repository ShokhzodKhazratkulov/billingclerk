/**
 * PR-4a a2 GUARD — row virtualization / no DOM bomb.
 *
 * The bug: the "All" page size was a 100k sentinel that mounted every row into
 * the DOM. The fix virtualizes the body above the 200-row threshold so only the
 * windowed rows mount, regardless of page size.
 *
 * Seeds 600 loads (comfortably over the 200 threshold — enough to prove windowing
 * without the seed+render cost of 5k, which timed out on CI), sets page size to
 * "All", and asserts the DOM holds far fewer virtual rows than 600 while the "of 600"
 * readout confirms the full set is in the (virtual) page. Red-on-regression:
 * remove virtualization → 600 <tr>s → the bounded-count assertion fails.
 */
import { test, expect, db } from "./fixtures";
import { seedManyLoads } from "./seed";

// 600 > VIRTUALIZE_THRESHOLD (200), so windowing engages; small enough to seed
// and render well within the timeout. If virtualization breaks, 600 mounted
// rows still blow past DOM_ROW_CEILING → red.
const BULK = 600;
const DOM_ROW_CEILING = 120; // windowed Ant rows + overscan ≪ 600

test("billing table windows a large page instead of mounting every row", async ({
  isolatedContext,
  seeded,
}) => {
  test.setTimeout(90_000); // seed + first-render of a large set on a CI runner

  const n = await seedManyLoads(db(), seeded.orgId, BULK);
  expect(n).toBe(BULK);

  const page = await isolatedContext.newPage();
  await page.goto("/billing");
  // Before switching to All, the non-virtual Ant table is one logical
  // DataTable with the expected sticky header/body pair.
  const tableContainer = page.locator('[data-slot="table-container"]');
  await expect(tableContainer).toHaveCount(1, { timeout: 60_000 });
  await expect(tableContainer.locator(".ant-table-container")).toHaveCount(1);
  await expect(tableContainer.locator(".ant-table-header > table")).toBeVisible();
  await expect(tableContainer.locator(".ant-table-body > table")).toBeVisible();
  await expect(page.locator("table")).toHaveCount(2);
  // Wait until the data has actually loaded (the range readout appears) before
  // touching the page-size control — avoids racing the client fetch.
  await expect(page.getByText(/\d+–\d+ of \d+/)).toBeVisible({ timeout: 60_000 });

  // Open the page-size Ant Select scoped to the adjacent "Rows:" control, then
  // pick "All" so the whole set is one virtual page. Scoping to the control row
  // avoids colliding with the table's other Ant comboboxes.
  const rowsControl = page.getByText("Rows:", { exact: true }).locator("..");
  const rowsTrigger = rowsControl.getByRole("combobox");
  await expect(rowsTrigger).toBeVisible({ timeout: 60_000 });
  await rowsTrigger.click();
  // Ant virtualizes the accessibility listbox as well as the visual menu, so
  // the "All" row can be present in the visible popup without an AX option
  // node until it receives focus. Target the visible product option instead
  // of a transient virtual accessibility node.
  const allOption = page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: /^All$/ });
  await expect(allOption).toBeVisible({ timeout: 15_000 });
  await allOption.click();

  // Read the actual total from the "X–Y of N" readout. Don't hardcode BULK: the
  // isolated tenant is seeded withSampleData (3 loads) PLUS our bulk rows, so the
  // total is BULK+3. We only need N to be well over the virtualize threshold.
  const readout = page.getByText(/\d+–\d+ of \d+/);
  await expect(readout).toBeVisible({ timeout: 60_000 });
  const total = Number((await readout.textContent())?.match(/of (\d+)/)?.[1] ?? "0");
  expect(total).toBeGreaterThan(500); // comfortably over the 200 threshold

  // Ant's virtual body renders div-based `.ant-table-row` nodes rather than
  // `<tbody><tr>` rows. The tell is still that only the window is mounted.
  const domRowCount = await page
    .locator('[data-slot="table-container"] .ant-table-tbody-virtual-holder .ant-table-row')
    .count();
  expect(domRowCount).toBeLessThan(DOM_ROW_CEILING);
  expect(domRowCount).toBeGreaterThan(0);
});
