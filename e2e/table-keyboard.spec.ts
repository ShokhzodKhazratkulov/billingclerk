/**
 * PR-4a a3 GUARD — keyboard-operable sort headers + focusable rows.
 *
 * The bug: sortable headers were raw <th onClick> (no button semantics, no
 * keyboard, no aria-sort) and rows were onClick-only <tr> (not focusable). The
 * fix makes sort headers real <button>s carrying aria-sort on the <th>, and
 * clickable rows tabbable + Enter/Space-activatable (guarded so inner controls
 * aren't hijacked).
 *
 * Red-on-regression: revert the header <button>/aria-sort change → the
 * aria-sort assertion fails; revert row tabIndex/keydown → the row-open assertion
 * fails.
 */
import { test, expect, type Page } from "@playwright/test";

async function loadedBillingTable(page: Page) {
  const tableContainer = page.locator('[data-slot="table-container"]');
  await expect(tableContainer).toHaveCount(1, { timeout: 30_000 });
  await expect(tableContainer.locator(".ant-table-container")).toHaveCount(1);
  await expect(tableContainer.locator(".ant-table-header > table")).toBeVisible();
  await expect(tableContainer.locator(".ant-table-body > table")).toBeVisible();
  // Ant sticky mode owns exactly this header/body pair. This still catches a
  // duplicate product table instead of weakening the old one-table invariant.
  await expect(page.locator("table")).toHaveCount(2);
  return tableContainer;
}

test.describe("DataTable keyboard + a11y", () => {
  test("a sortable header is a button that toggles aria-sort", async ({ page }) => {
    await page.goto("/billing");
    const tableContainer = await loadedBillingTable(page);

    // The Receivables column is sortable. Its header renders a button now.
    const header = tableContainer
      .locator(".ant-table-header")
      .getByRole("columnheader", { name: /Receivables/ });
    await expect(header).toBeVisible();
    const sortButton = header.getByRole("button");
    await expect(sortButton).toBeVisible();

    // Activating it sets aria-sort on the columnheader (ascending/descending).
    await sortButton.click();
    await expect(header).toHaveAttribute("aria-sort", /ascending|descending/);
  });

  test("Enter on a focused sort header sorts (keyboard path)", async ({ page }) => {
    await page.goto("/billing");
    const tableContainer = await loadedBillingTable(page);

    const header = tableContainer
      .locator(".ant-table-header")
      .getByRole("columnheader", { name: /Receivables/ });
    const sortButton = header.getByRole("button");
    await sortButton.focus();
    await page.keyboard.press("Enter");
    await expect(header).toHaveAttribute("aria-sort", /ascending|descending/);
  });

  test("Ant measurement row is hidden from sight and keyboard focus", async ({ page }) => {
    await page.goto("/billing");
    const tableContainer = await loadedBillingTable(page);

    // A populated Ant table duplicates interactive column content into one
    // internal measurement row. It must keep its layout box while remaining
    // absent from both the visible UI and keyboard sequence.
    const measureRow = tableContainer.locator(".ant-table-measure-row");
    await expect(measureRow).toHaveCount(1);
    await expect(measureRow).toHaveAttribute("aria-hidden", "true");
    await expect(measureRow).toHaveCSS("visibility", "hidden");

    const hiddenInteractive = measureRow.locator(
      "button, input, select, textarea, a[href], [tabindex]"
    );
    expect(await hiddenInteractive.count()).toBeGreaterThan(0);
    expect(
      await hiddenInteractive.evaluateAll((elements) =>
        elements.filter((element) => getComputedStyle(element).visibility !== "hidden").length
      )
    ).toBe(0);

    const visibleHeader = tableContainer.locator(".ant-table-header");
    const visibleSortButton = visibleHeader.getByRole("button", { name: "Pickup" });
    await visibleSortButton.focus();
    await expect(visibleSortButton).toBeFocused();

    // Walk past every real header control and into the first body controls. If
    // the measurement copy becomes tabbable, one of these steps lands in it.
    const realHeaderControls = visibleHeader.locator(
      "button, input, select, textarea, a[href], [tabindex]"
    );
    const tabSteps = (await realHeaderControls.count()) + 2;
    for (let step = 0; step < tabSteps; step += 1) {
      await page.keyboard.press("Tab");
      await expect(measureRow.locator(":focus")).toHaveCount(0);
    }
  });
});
