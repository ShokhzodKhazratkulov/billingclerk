/**
 * Dispatch-board critical-flow E2E. These cover the exact bug classes that have
 * actually bitten this app:
 *
 *   1. Slow / stuck empty table — the board must leave the skeleton and render
 *      real rows within a hard timeout (regression guard for the "empty table
 *      sits forever" bug, where the loads fetch was gated behind a serial
 *      getSession round-trip).
 *   2. Rate column sorts NUMERICALLY (raw cents), not lexically — "$1,000"
 *      must sort above "$900", not below it. This is the AGENTS.md
 *      money-as-cents invariant surfaced in the UI.
 *   3. Search filters by broker name AND load number.
 *   4. A row opens its LoadDrawer (the dossier's successor).
 *   5. Reassigning a driver re-settles the load with the NEW driver's
 *      company-cut margin and PERSISTS it (the driver-only-PUT ledger bug).
 *
 * Rewritten 2026-07-01 against the redesigned UI: the dispatch board moved from
 * "/" (now the cockpit dashboard) to /dispatch, the expandable dossier became a
 * right-hand LoadDrawer dialog, and inline assign is a Radix popover
 * (dispatch-inline.tsx). The first CI e2e run caught the old spec asserting a
 * root-page h1 that no longer exists.
 *
 * Every test uses an isolated seeded tenant and signed session. Reassignment
 * must not change the shared driver activity fixtures read by another spec.
 * No Google OAuth, no test-only login route.
 *
 * Seeded fixtures (e2e/seed.ts): 3 InTransit loads, all assigned to
 * "Test Driver" (marginPercent 10 = company keeps 10%):
 *   Acme Freight  L-1001 $1,000.00 → net $100.00
 *   Beta Logistics L-1002  $900.00
 *   Zenith Hauling L-1003 $2,500.00
 * Second driver "Owner Op Driver" (marginPercent 50) exists but is unassigned,
 * so its name appears ONLY inside the assign popover — no locator collision.
 */
import { type Page } from "@playwright/test";
import { test as isolatedTest, expect } from "./fixtures";

const test = isolatedTest.extend({
  page: async ({ isolatedContext }, provide) => {
    await provide(await isolatedContext.newPage());
  },
});

const SEEDED_BROKERS = /Acme Freight|Beta Logistics|Zenith Hauling/;

/** The dispatch table's real data rows (skeleton/error/empty rows carry none of
 *  the seeded broker names; the LoadDrawer is a portal outside the table). */
function dataRows(page: Page) {
  return page.locator("tbody tr").filter({ hasText: SEEDED_BROKERS });
}

/** Read the customer controls in row order, independent of visible column order. */
async function readBrokerOrder(page: Page): Promise<string[]> {
  const cells = await dataRows(page)
    .getByRole("button", { name: /^Open load .* for / })
    .allInnerTexts();
  return cells
    .map((t) => t.match(SEEDED_BROKERS)?.[0] ?? "")
    .filter(Boolean);
}

async function waitForBoardLoaded(page: Page) {
  // 30s tolerance: against a cold dev server the FIRST hit also triggers Next's
  // on-demand route compile for /dispatch and /api/loads. This guards the real
  // bug (a STUCK skeleton / premature empty state), not first-compile latency —
  // a built server (the config's default webServer) resolves in <2s.
  await expect(dataRows(page)).toHaveCount(3, { timeout: 30_000 });
}

test.describe("Dispatch board", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dispatch?mode=table");
    // Confirms the signed cookie passed BOTH proxy.ts and getSession: we are
    // NOT bounced to /login, and the authed shell rendered. The brand is a
    // sidebar <span> (app-shell.tsx), only present inside the authed shell.
    await expect(page).toHaveURL(/\/dispatch/);
    await expect(page.getByText("Haulspan", { exact: true })).toBeVisible();
  });

  test("renders the seeded rows within timeout (no stuck empty state)", async ({ page }) => {
    await waitForBoardLoaded(page);
    await expect(page.getByText("No loads yet")).toHaveCount(0);
    await expect(dataRows(page).filter({ hasText: "Acme Freight" })).toHaveCount(1);
    await expect(dataRows(page).filter({ hasText: "Zenith Hauling" })).toHaveCount(1);
  });

  test("Rate column sorts numerically (cents, not lexical)", async ({ page }) => {
    await waitForBoardLoaded(page);

    const rateHeader = page.getByRole("columnheader", { name: /Rate/ });

    // First click → ascending. $900 (90000c) must come FIRST, $2,500 last.
    // A lexical sort would put "$1,000.00" before "$900.00" — this asserts it
    // does NOT.
    await rateHeader.click();
    await expect
      .poll(async () => readBrokerOrder(page), { timeout: 8_000 })
      .toEqual(["Beta Logistics", "Acme Freight", "Zenith Hauling"]);

    // Second click → descending. $2,500 first.
    await rateHeader.click();
    await expect
      .poll(async () => readBrokerOrder(page))
      .toEqual(["Zenith Hauling", "Acme Freight", "Beta Logistics"]);
  });

  test("search filters by broker and by load number", async ({ page }) => {
    await waitForBoardLoaded(page);

    const search = page.getByPlaceholder("Search loads...");
    await search.fill("Acme");
    await expect(dataRows(page)).toHaveCount(1);
    await expect(dataRows(page).first()).toContainText("Acme Freight");

    // Load-number search also matches (the filter checks loadNumber too).
    await search.fill("L-1003");
    await expect(dataRows(page)).toHaveCount(1);
    await expect(dataRows(page).first()).toContainText("Zenith Hauling");

    // Clearing restores all rows.
    await search.fill("");
    await expect(dataRows(page)).toHaveCount(3);
  });

  test("a row opens its load drawer", async ({ page }) => {
    await waitForBoardLoaded(page);

    // Drawer is hidden until a row is clicked.
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Use the named open control: the first column now includes Copy, which
    // deliberately does not open a drawer.
    await page.getByRole("button", { name: "Open load L-1001 for Acme Freight", exact: true }).click();

    // The drawer renders the load identity + the money strip.
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible({ timeout: 8_000 });
    await expect(drawer.getByRole("heading", { name: "Acme Freight" })).toBeVisible();
    await expect(drawer.getByText("Gross", { exact: true })).toBeVisible();
    await expect(drawer.locator("#load-drawer-overview").getByText("$1,000.00", { exact: true })).toBeVisible();

    // Escape closes it (focus/dismiss contract of the hand-rolled drawer).
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  // Regression guard for the driver-reassignment ledger bug: a driver-only PUT
  // (no financials in the body) must re-settle the load with the NEW driver's
  // company-cut margin and PERSIST it. Acme is $1,000 gross. "Test Driver"
  // keeps the company 10% → net $100; "Owner Op Driver" keeps 50% → net $500.
  // The bug computed the new split server-side but skipped the financials write
  // (upsert gated on `financials` being present), so the ledger stayed at $100.
  test("reassigning a driver re-settles the margin (company-cut)", async ({ page }) => {
    await waitForBoardLoaded(page);

    await page.getByRole("button", { name: "Open load L-1001 for Acme Freight", exact: true }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible({ timeout: 8_000 });

    // Money strip reflects the seeded driver: net $100.00 of $1,000.00 gross.
    await expect(drawer.getByText("$100.00", { exact: true })).toBeVisible();

    // Open the assign popover from the drawer header (trigger shows the current
    // driver). The popover portals to <body>, so options live OUTSIDE the
    // dialog; the row chips all say "Test Driver", and "Owner Op Driver" only
    // exists inside the popover, so the option locator is unambiguous. The
    // picker is now a Command listbox (kit Popover+Command): the trigger stays a
    // button, but the rows expose as role="option".
    await drawer.getByRole("button", { name: /Test Driver/ }).click();
    const picker = page.getByRole("dialog", { name: "Find a driver" });
    const popoverSearch = picker.getByRole("combobox", {
      name: "Find a driver",
    });
    await expect(popoverSearch).toBeVisible();
    await popoverSearch.fill("Owner Op");
    await page.getByRole("option", { name: /Owner Op Driver/ }).click();

    // The margin must FLIP to $500 net (50% of $1,000) and stay flipped after
    // the mutation's query refetch — proving the new split was PERSISTED, not
    // just recomputed and discarded. Gross is untouched.
    await expect(drawer.getByText("$500.00", { exact: true })).toBeVisible({ timeout: 8_000 });
    await expect(drawer.getByText("$100.00", { exact: true })).toHaveCount(0);
    await expect(drawer.locator("#load-drawer-overview").getByText("$1,000.00", { exact: true })).toBeVisible();

    await page.reload();
    await waitForBoardLoaded(page);
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: /Owner Op Driver/ })).toBeVisible();
    await expect(drawer.locator("#load-drawer-overview").getByText("$500.00", { exact: true })).toBeVisible();
  });
});
