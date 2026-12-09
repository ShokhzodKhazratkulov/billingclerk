/**
 * Billing view critical-flow E2E. Guards the three owner-reported regressions
 * that drove the single-table rewrite (billing-view.tsx):
 *
 *   1. ONE logical table, not split by weeks — the old design rendered ~28
 *      stacked DataTables (one per week), which the owner hated and which was
 *      the main slowness. Ant sticky mode uses separate header/body <table>
 *      elements inside that one logical DataTable container.
 *   2. Notes is hidden by default in the minimal Billing view, but remains
 *      available from Columns and keeps its visibility across reloads.
 *   3. Editing an enabled Notes column (type + blur) persists through the API.
 *   4. Week is a filter over the one table, not a column or table boundary.
 *   Plus: the pagination controls bar is present (50/page).
 *
 * Auth: the seeded, signed session cookie from global-setup (use.storageState) —
 * no login flow. Seed fixtures (e2e/seed.ts): 3 InTransit loads —
 * Acme Freight / Beta Logistics / Zenith Hauling — all with Pending invoices.
 */
import { test, expect, type Page } from "@playwright/test";
import { expectOpenAntDialog } from "./helpers/open-ant-dialog";

const SEEDED_BROKERS = /Acme Freight|Beta Logistics|Zenith Hauling/;

/** Real data rows — skeleton/empty rows carry none of the seeded broker names. */
function dataRows(page: Page) {
  return page.locator("tbody tr").filter({ hasText: SEEDED_BROKERS });
}

async function waitForBillingLoaded(page: Page) {
  // 30s tolerance for the first-hit route compile against a cold dev server;
  // a built server resolves in <2s. Guards a STUCK skeleton, not compile latency.
  await expect(dataRows(page)).toHaveCount(3, { timeout: 30_000 });
}

async function enableBillingColumn(page: Page, name: string) {
  await page.getByRole("button", { name: "Choose visible columns" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose visible columns" });
  await expectOpenAntDialog(dialog);
  const toggle = dialog.getByRole("checkbox", { name, exact: true });
  await expect(toggle).not.toBeChecked();
  // The hosted failure never established that Notes became enabled. Require
  // that state before dismissing the chooser or testing note persistence.
  await toggle.check();
  await expect(toggle).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
}

test.describe("Billing view", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/billing");
    await expect(page).toHaveURL(/\/billing/);
    // Authed shell rendered (not bounced to /login).
    await expect(page.getByText("Haulspan", { exact: true })).toBeVisible();
  });

  test("renders ONE table (not split by weeks)", async ({ page }) => {
    await waitForBillingLoaded(page);
    // Ant sticky mode deliberately splits one logical table into a header table
    // and a body table. Guard the product-level invariant without mistaking
    // those two implementation tables for two billing tables.
    const tableContainer = page.locator('[data-slot="table-container"]');
    await expect(tableContainer).toHaveCount(1);
    await expect(tableContainer.locator(".ant-table-container")).toHaveCount(1);
    await expect(tableContainer.locator(".ant-table-header > table")).toBeVisible();
    await expect(tableContainer.locator(".ant-table-body > table")).toBeVisible();
    // Both physical tables must belong to the one Ant container; an additional
    // product table anywhere on the surface still fails this regression.
    await expect(page.locator("table")).toHaveCount(2);
    // All three seeded loads live in that ONE logical table's body.
    await expect(dataRows(page)).toHaveCount(3);
  });

  test("fixed-width cells contain their contents instead of painting over neighbors", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForBillingLoaded(page);

    const tableContainer = page.locator('[data-slot="table-container"]');
    const bodyScroller = tableContainer.locator(".ant-table-body");
    await expect(bodyScroller).toBeVisible();

    const geometry = await bodyScroller.evaluate((scroller) => {
      // Ant injects one zero-height, visibility:hidden sizing row whose cells
      // intentionally retain visible overflow. It never paints user content;
      // the product contract applies to the actual data rows below it.
      const cells = Array.from(
        scroller.querySelectorAll<HTMLTableCellElement>(
          "tbody tr:not(.ant-table-measure-row) td"
        )
      );
      return {
        clientWidth: scroller.clientWidth,
        scrollWidth: scroller.scrollWidth,
        visibleOverflowCells: cells
          .map((cell) => ({
            className: cell.className,
            inlineStyle: cell.getAttribute("style"),
            overflowX: getComputedStyle(cell).overflowX,
            overflowY: getComputedStyle(cell).overflowY,
          }))
          .filter(
            (cell) =>
              cell.overflowX === "visible" || cell.overflowY === "visible"
          ),
      };
    });

    // Billing intentionally exceeds this viewport and must expose horizontal
    // scrolling. Every cell clips to its numeric colgroup width, so controls
    // remain in their own column while the operator scrolls to wider fields.
    expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
    expect(geometry.visibleOverflowCells).toEqual([]);
  });

  test("the Notes column is hidden by default and available from Columns", async ({ page }) => {
    await waitForBillingLoaded(page);
    await expect(page.getByRole("columnheader", { name: "Notes" })).toHaveCount(0);
    await enableBillingColumn(page, "Notes");
    await expect(page.getByRole("columnheader", { name: "Notes" })).toBeVisible();
  });

  test("Week is a filter over the one table, not a column", async ({ page }) => {
    await waitForBillingLoaded(page);
    await expect(
      page.getByRole("group", { name: "Filters" }).getByRole("button", { name: "Week" })
    ).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Week" })).toHaveCount(0);
  });

  test("editing a note persists across reload", async ({ page }) => {
    await waitForBillingLoaded(page);
    await enableBillingColumn(page, "Notes");

    const noteInput = dataRows(page)
      .filter({ hasText: "Acme Freight" })
      .getByRole("textbox", { name: /Notes for load/ });
    await expect(noteInput).toBeVisible();

    await noteInput.fill("Called broker, PO confirmed");
    await expect(noteInput).toHaveValue("Called broker, PO confirmed");
    // Blur commits (onNotesUpdate → PUT /api/loads). Move focus off the input.
    const putNote = page.waitForResponse(
      (r) => r.url().includes("/api/loads") && r.request().method() === "PUT"
    );
    await noteInput.blur();
    expect((await putNote).ok()).toBe(true);

    await page.reload();
    await waitForBillingLoaded(page);
    await expect(
      dataRows(page)
        .filter({ hasText: "Acme Freight" })
        .getByRole("textbox", { name: /Notes for load/ })
    ).toHaveValue("Called broker, PO confirmed");
  });

  test("pagination controls are present", async ({ page }) => {
    await waitForBillingLoaded(page);
    // The controls bar always renders: the "X–Y of N" range + rows-per-page
    // selector. Prev/Next only show past one page, but the range + selector are
    // the always-on pagination affordance.
    await expect(page.getByText(/\d+–\d+ of \d+/)).toBeVisible();
    await expect(page.getByRole("combobox").or(page.locator("select")).first()).toBeVisible();
  });

  test("clearing a due date persists across reload (audit #5 — was a silent no-op)", async ({ page }) => {
    await waitForBillingLoaded(page);
    const trigger = page.getByRole("button", { name: "Edit due date for load L-1001", exact: true });
    await expect(trigger).toBeVisible();

    // The row opens an explicit-save editor. Choosing a calendar day alone
    // changes its draft; only Save is allowed to commit the date.
    await trigger.click();
    const editor = page.getByRole("dialog", { name: "Due date · L-1001", exact: true });
    const dateInput = editor.getByRole("textbox", { name: "Due date for load L-1001" });
    await expectOpenAntDialog(editor);
    await dateInput.click();
    const calendar = page.locator(".ant-picker-dropdown:visible");
    await expect(calendar).toBeVisible();
    const day = calendar.locator(".ant-picker-cell-in-view").filter({ hasText: /^15$/ }).first();
    // Chromium can scroll the document behind this fixed modal when it brings
    // a portaled day into view. Let Ant realign the calendar before clicking;
    // otherwise the same screen coordinate can land on the preceding week.
    await day.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise<void>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    await day.click();
    await expect(calendar).not.toBeVisible();
    await expect(dateInput).toHaveValue(/15/);
    const putSet = page.waitForResponse(
      (r) => r.url().includes("/api/loads") && r.request().method() === "PUT" && r.ok()
    );
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await putSet;
    await expect(editor).not.toBeVisible();
    await expect(trigger).toContainText(/15/);
    // Calendar/editor actions must not open the row's load drawer.
    await expect(page.locator(".ant-drawer-content-wrapper:visible")).toHaveCount(0);

    // CLEAR the draft, then explicitly Save. The old empty-string writer
    // silently kept the saved date; reload below catches that regression.
    await trigger.click();
    await expectOpenAntDialog(editor);
    const picker = dateInput.locator(
      "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' ant-picker ')][1]"
    );
    // Ant exposes Clear on hover OR focus-within. Focus keeps it actionable
    // while the opening modal moves; a transient hover can leave the icon
    // pointer-events:none before Playwright is able to move onto it.
    await dateInput.focus();
    await picker.getByRole("button", { name: "Clear" }).click();
    await expect(dateInput).toHaveValue("");
    const putClear = page.waitForResponse(
      (r) => r.url().includes("/api/loads") && r.request().method() === "PUT" && r.ok()
    );
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    const cleared = await putClear;
    expect(cleared.request().postDataJSON()).toMatchObject({ financials: { dueDate: null } });
    await expect(editor).not.toBeVisible();

    await page.reload();
    await waitForBillingLoaded(page);
    await expect(trigger).toHaveText("Not set");
    await trigger.click();
    await expectOpenAntDialog(editor);
    await expect(dateInput).toHaveValue("");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  });
});

// Billing FILTER BAR (P-BILLING.filters) — Status/Due date/Broker/Driver field
// filters over the SAME billing-filters.ts predicate the vitest suite covers.
// All 3 seeded loads (Acme Freight/Beta Logistics/Zenith Hauling) carry
// invoiceStatus:"Pending" (seed.ts), so filtering to Pending keeps all 3 and
// filtering to Paid empties the table — a load-bearing, self-verifying
// assertion that needs no extra seeding beyond the shared tenant.
test.describe("Billing filter bar", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/billing");
    await expect(page).toHaveURL(/\/billing/);
  });

  test("Status filter narrows rows and writes ?f= to the URL", async ({ page }) => {
    await waitForBillingLoaded(page);

    // Open the Status chip and select "Pending" — every seeded load carries
    // this status, so the table stays at 3 rows (narrows to "everything", but
    // through the real filter path, not a no-op).
    await page.getByRole("group", { name: "Filters" }).getByRole("button", { name: "Status" }).click();
    let statusDialog = page.getByRole("dialog", { name: "Filter: Status" });
    await statusDialog.getByRole("checkbox", { name: "Pending", exact: true }).click();
    await expect(dataRows(page)).toHaveCount(3);
    await expect(page).toHaveURL(/[?&]f=/);

    // Close the popover, then re-open and switch to "Paid" — no seeded load
    // carries that status, so the table empties and the filter-aware empty
    // state (not the generic "no records" message) renders.
    await page.keyboard.press("Escape");
    await page.getByRole("group", { name: "Filters" }).getByRole("button", { name: /Status/ }).click();
    statusDialog = page.getByRole("dialog", { name: "Filter: Status" });
    await statusDialog.getByRole("checkbox", { name: "Pending", exact: true }).click(); // deselect Pending
    await statusDialog.getByRole("checkbox", { name: "Paid", exact: true }).click();
    await expect(dataRows(page)).toHaveCount(0);
    await expect(page.getByText(/No loads match your search\/filters/)).toBeVisible();
  });

  test("a deep-linked ?f= restores the active Status filter on load", async ({ page }) => {
    // Hand-construct the same ?f= JSON shape parseBillingFilters accepts
    // (lib/billing-filters.ts) — proves the deep link round-trips through the
    // real decode path, not just a same-session state change.
    const filters = {
      invoiceStatuses: ["Paid"],
      brokers: [],
      driverIds: [],
      dueDateWindow: { kind: "any" },
    };
    await page.goto(`/billing?f=${encodeURIComponent(JSON.stringify(filters))}`);
    await expect(page).toHaveURL(/\/billing/);

    // No seeded load is Paid, so the deep-linked filter renders the
    // filter-aware empty state immediately — proving ?f= hydrated before the
    // table ever showed the unfiltered 3 rows.
    await expect(page.getByText(/No loads match your search\/filters/)).toBeVisible({ timeout: 30_000 });
    // The Status chip reflects the restored selection (count badge = 1).
    await expect(page.getByRole("group", { name: "Filters" }).getByRole("button", { name: /Status/ })).toContainText("1");
  });
});

// Settings ?tab= deep link (P-TIER1.1): the vertical SettingsTab pills are now a
// real Tabs tablist, and the active tab mirrors into ?tab=. A shared link like
// /settings?tab=team must open Team & Access directly, not Profile.
test.describe("Settings deep link", () => {
  test("/settings?tab=team opens the Team tab", async ({ page }) => {
    await page.goto("/settings?tab=team");
    // The Team & Access tab is the SELECTED tab in the settings tablist.
    await expect(
      page.getByRole("tab", { name: /Team & Access/ })
    ).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  });
});
