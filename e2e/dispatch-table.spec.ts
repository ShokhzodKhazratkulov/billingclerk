/**
 * Dispatch TABLE E2E (PR-4b) — the dense system-of-record load list at /dispatch
 * (mode defaults to "table"), after its migration onto the shared <DataTable>
 * primitive (src/components/kit/data-table). dispatch-board.tsx owns the
 * ColumnDefs + controlled sort; DataTable owns the row engine, sticky header,
 * pagination, and the single logical table container. Ant sticky mode renders
 * separate header/body <table> elements inside that container.
 *
 * Covers:
 *   1. Eight core columns render; secondary columns remain configurable.
 *   2. Exactly ONE logical DataTable on the surface (guards b2 intent).
 *   3. Sortable headers (Customer/Status/Pickup/Rate) expose aria-sort; Route
 *      does not. Rate's first click is ASCENDING (sortDescFirst:false).
 *   4. Per-view sort reset: a manual sort clears on tab switch and re-applies the
 *      view default (controlled-sort a5 wiring: pickView → setSorting → DataTable).
 *   5. Page reset on filter SHRINK (DataTable's internal shrink-reset effect).
 *   6. Driver-assign popover reassigns via the SAME useUpdateLoad path from a
 *      cell: fn (money/state-adjacent) — no error toast, chip updates.
 *
 * Auth/seed: BLOCK A uses the shared signed-cookie storageState (global-setup;
 * 3 sample loads Acme Freight/Beta Logistics/Zenith Hauling, L-1001/1002/1003,
 * all InTransit + assigned to "Test Driver" → baseUnassigned===0 → dispatch
 * auto-opens on "all"). BLOCK B seeds its own isolated tenant for the volume +
 * mutation tests so they never leak into the shared tenant other specs read.
 * Counts are read from the "X–Y of N" range readout, never hardcoded beyond the
 * 3 known samples.
 */
import { test as sharedTest, expect as sharedExpect, type Page } from "@playwright/test";
import { test as isoTest, expect as isoExpect, db } from "./fixtures";
import { seedManyLoads } from "./seed";

// ─── BLOCK A — shared storageState ───

sharedTest.describe("Dispatch table (shared tenant)", () => {
  const gotoTable = async (page: Page) => {
    await page.goto("/dispatch?mode=table");
    // The Customer header only renders on the data-ready DataTable branch (past
    // the skeleton). 30s: cold server pays the route/shell compile on first hit.
    await sharedExpect(
      page.getByRole("columnheader", { name: "Customer" })
    ).toBeVisible({ timeout: 30_000 });
  };

  sharedTest("renders eight core columns and keeps secondary columns configurable", async ({ page }) => {
    await gotoTable(page);
    for (const name of [
      "Load #", "Customer", "Route", "Vehicle", "Driver", "Status", "Pickup", "Rate",
    ]) {
      await sharedExpect(page.getByRole("columnheader", { name })).toBeVisible();
    }
    await sharedExpect(page.getByRole("columnheader")).toHaveCount(8);
    await page.getByRole("button", { name: "Choose visible columns" }).click();
    const chooser = page.getByRole("dialog", { name: "Choose visible columns" });
    for (const name of ["Origin", "Destination", "Delivery", "Miles", "RPM"]) {
      await sharedExpect(chooser.getByRole("checkbox", { name, exact: true })).toBeVisible();
    }
    await page.keyboard.press("Escape");
  });

  sharedTest("exactly ONE logical table on the dispatch surface", async ({ page }) => {
    await gotoTable(page);
    const tableContainer = page.locator('[data-slot="table-container"]');
    await sharedExpect(tableContainer).toHaveCount(1);
    await sharedExpect(tableContainer.locator(".ant-table-container")).toHaveCount(1);
    await sharedExpect(tableContainer.locator(".ant-table-header > table")).toBeVisible();
    await sharedExpect(tableContainer.locator(".ant-table-body > table")).toBeVisible();
    // Sticky header/body are the only two physical tables. A second dispatch
    // DataTable or any stray product table on this surface remains a failure.
    await sharedExpect(page.locator("table")).toHaveCount(2);
  });

  sharedTest("sortable headers expose aria-sort; non-sortable do not; Rate sorts ascending first", async ({ page }) => {
    await gotoTable(page);
    for (const name of ["Customer", "Status", "Pickup", "Rate"]) {
      await sharedExpect(
        page.getByRole("columnheader", { name })
      ).toHaveAttribute("aria-sort", /ascending|descending|none/);
    }
    // Route is a display column (enableSorting:false) → no aria-sort at all.
    await sharedExpect(
      page.getByRole("columnheader", { name: "Route" })
    ).not.toHaveAttribute("aria-sort", /.*/);
    // sortDescFirst:false on ledger → first click ascending, not descending.
    await page.getByRole("button", { name: "Rate" }).click();
    await sharedExpect(
      page.getByRole("columnheader", { name: "Rate" })
    ).toHaveAttribute("aria-sort", "ascending");
  });

  sharedTest("per-view sort resets to the view default on tab switch", async ({ page }) => {
    await gotoTable(page);
    // Manual sort on Rate (ascending).
    await page.getByRole("button", { name: "Rate" }).click();
    await sharedExpect(
      page.getByRole("columnheader", { name: "Rate" })
    ).toHaveAttribute("aria-sort", "ascending");
    // Switch to In Transit — viewSortDefault(inTransit) = [{ nodeDate, asc }].
    // Ant keeps the semantic radio visually hidden, so click its visible label.
    await page.getByRole("radio", { name: /In Transit/ }).locator("..").click();
    // Rate is no longer the sort key; Pickup (nodeDate) reflects the view default.
    await sharedExpect(
      page.getByRole("columnheader", { name: "Rate" })
    ).toHaveAttribute("aria-sort", "none");
    await sharedExpect(
      page.getByRole("columnheader", { name: "Pickup" })
    ).toHaveAttribute("aria-sort", "ascending");
  });

  sharedTest("tablet keeps every dispatch mode inside the document viewport", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });

    for (const mode of ["table", "board", "week"] as const) {
      await page.goto(`/dispatch?mode=${mode}`);
      const label = mode === "table" ? "Table" : mode === "board" ? "Board" : "Week";
      await sharedExpect(page.getByRole("radio", { name: label })).toBeChecked({
        timeout: 30_000,
      });
      await sharedExpect
        .poll(() =>
          page.evaluate(() => ({
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
          })),
        )
        .toEqual({ clientWidth: 768, scrollWidth: 768 });
    }
  });
});

// ─── BLOCK B — isolated tenant (mutations + volume) ───

isoTest.describe("Dispatch table (isolated tenant)", () => {
  isoTest("page resets when a filter shrinks the set below the current page", async ({ isolatedContext, seeded }) => {
    // 60 bulk loads → >1 page at 25/page. Bulk rows are InTransit + assigned, so
    // the fleet auto-opens on "all" (there ARE >0 unassigned only if sample data
    // had any; withSampleData=true adds 3 assigned InTransit → still 0 unassigned).
    await seedManyLoads(db(), seeded.orgId, 60);
    const page = await isolatedContext.newPage();
    await page.goto("/dispatch?mode=table");
    await isoExpect(
      page.getByRole("columnheader", { name: "Customer" })
    ).toBeVisible({ timeout: 30_000 });

    // Go to page 2 → range no longer starts at 1.
    await page.getByRole("button", { name: "Next page" }).click();
    await isoExpect(page.getByText(/\b26–/)).toBeVisible();

    // Search to a single row → filtered count (1) < current page start (26) →
    // DataTable's shrink-reset snaps back to page 1.
    const search = page.getByRole("textbox", { name: "Search loads" });
    await search.fill("BULK-00001");
    await isoExpect(page.getByText(/^1–1 of 1/)).toBeVisible();

    // Clear → back to page 1 showing 1–25.
    await search.fill("");
    await isoExpect(page.getByText(/^1–25 /)).toBeVisible();
    await page.close();
  });

  isoTest("header stays pinned while the table body scrolls", async ({ isolatedContext, seeded }) => {
    // Same guard as e2e/table-sticky.spec.ts, but for the dispatch consumer. The
    // sticky header only pins if dispatch's <Card> is p-0 + overflow-hidden, so
    // the DataTable's own max-h-[70vh] overflow-auto div is the sole scroller. A
    // plain padded Card leaves that scroller unbounded and the header scrolls away
    // with the page. Red-on-regression: drop the Card className → header off-screen.
    // 60 rows; dispatch shows 25/page at py-4 (~60px each) → ~1500px of body,
    // comfortably past a 70vh viewport slice, so the default page already
    // overflows the bounded container. No need to touch the page-size Select.
    await seedManyLoads(db(), seeded.orgId, 60);
    const page = await isolatedContext.newPage();
    await page.goto("/dispatch?mode=table");
    const header = page.getByRole("columnheader", { name: "Customer" });
    await isoExpect(header).toBeVisible({ timeout: 30_000 });

    const container = page.locator('[data-slot="table-container"]');
    await isoExpect(container).toBeVisible();
    await container.locator(".ant-table-body").evaluate((el) => { el.scrollTop = el.scrollHeight; });

    // After scrolling the body to the bottom, a truly sticky header is still in
    // the viewport. With the unbounded container it would have scrolled off.
    await isoExpect(header).toBeInViewport();
    await page.close();
  });

  isoTest("driver-assign popover reassigns via the shared mutation path", async ({ isolatedContext }) => {
    const page = await isolatedContext.newPage();
    await page.goto("/dispatch?mode=table");
    await isoExpect(
      page.getByRole("columnheader", { name: "Customer" })
    ).toBeVisible({ timeout: 30_000 });
    // Show all rows so the sample Acme Freight load is present regardless of view.
    // Ant keeps the semantic radio visually hidden, so click its visible label.
    await page.getByRole("radio", { name: /^All/ }).locator("..").click();

    // The Acme Freight row's driver chip reads "Test Driver" (seeded assigned).
    const row = page.locator("tbody tr").filter({ hasText: "Acme Freight" });
    await row.getByRole("button", { name: /Test Driver/ }).click();

    // Popover Command list — type then pick the second driver (" · <type>" suffix).
    const picker = page.getByRole("dialog", { name: "Find a driver" });
    await picker.getByRole("combobox", { name: "Find a driver" }).fill("Owner");
    await page.getByRole("option", { name: /Owner Op Driver/ }).click();

    // Same useUpdateLoad path as before — no error toast, chip reflects the change.
    await page.waitForTimeout(1500);
    await isoExpect(page.getByText(/error|failed/i)).toHaveCount(0);
    await isoExpect(row.getByRole("button", { name: /Owner Op Driver/ })).toBeVisible();
    await page.close();
  });
});
