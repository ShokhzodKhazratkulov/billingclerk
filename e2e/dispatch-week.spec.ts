/**
 * Dispatch WEEK BOARD (Phase W) E2E — the driver × day grid at /dispatch?mode=week
 * (dispatch-week-board.tsx + dispatch-week-card.tsx).
 *
 * Covers:
 *   1. Render: board region + Unassigned/driver lanes + a seeded card + the
 *      day-gross footer.
 *   2. Pager: "Previous week" writes ?week=YYYY-MM-DD; "This week" drops it
 *      (clean URL keeps only non-default state — use-url-state.ts).
 *   3. Card click opens the shared LoadDrawer; Escape closes it.
 *   4. ENTER on a focused card opens the drawer — the P6.5 keyboard split (the
 *      board's KeyboardSensor starts drags on SPACE only, so Enter is free to
 *      open; without the split dnd-kit ate Enter and cards could never open).
 *   5. A far-past ?week deep link renders "No loads this week" with zero cards.
 *
 * Flake guards baked in:
 *   - Seeded pickups are now−1/2/3 days (e2e/seed.ts), so on a Mon–Wed run some
 *     fall in LAST week. Card-bearing tests deep-link ?week=<now−1d>, the week
 *     that contains L-1001 BY CONSTRUCTION (the decoder snaps any day string to
 *     its UTC Monday).
 *   - No assertion names WHICH lane a card sits in: full-suite runs share one
 *     tenant (global-setup) and dashboard.spec reassigns L-1001's driver.
 *
 * All tests run authenticated via the signed session cookie from global-setup
 * (use.storageState) — same recipe as dashboard.spec.ts.
 */
import { test, expect, type Page } from "@playwright/test";

// The UTC day of L-1001's seeded pickup (now − 1 day) — anchors the deep link.
const ANCHOR_DAY = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

const board = (page: Page) => page.getByRole("region", { name: "Dispatch week board" });
// Week cards only — quick-add buttons are named "Add load — …", so /^Load / can't match them.
const cards = (page: Page) => board(page).getByRole("button", { name: /^Load / });

async function gotoWeek(page: Page, week?: string) {
  await page.goto(`/dispatch?mode=week${week ? `&week=${week}` : ""}`);
  // The region only exists past the skeleton (loads + drivers fetched). 30s
  // tolerance: a cold server's FIRST hit also pays the dnd-kit dynamic import;
  // the built server (config default) resolves in <2s.
  await expect(board(page)).toBeVisible({ timeout: 30_000 });
}

test.describe("Dispatch week board", () => {
  test("renders lanes, a seeded card, and the day-gross footer", async ({ page }) => {
    await gotoWeek(page, ANCHOR_DAY);
    // Every ACTIVE driver gets a lane even with zero loads — so "Test Driver"
    // is present regardless of who holds the freight. Unassigned is pinned
    // LAST (dispatch-week-board.tsx lane order); this only checks visibility,
    // not position, so it holds either way.
    await expect(board(page).getByText("Unassigned", { exact: true })).toBeVisible();
    await expect(board(page).getByLabel("Test Driver", { exact: true })).toBeVisible();
    // Card aria-label contract starts with a complete load-number sentence.
    await expect(board(page).getByRole("button", { name: /^Load L-1001\./ })).toBeVisible();
    await expect(board(page).getByText("Day gross")).toBeVisible();
  });

  test("pager writes ?week= and This week clears it", async ({ page }) => {
    await gotoWeek(page);
    await page.getByRole("button", { name: "Previous week" }).click();
    await expect(page).toHaveURL(/[?&]week=\d{4}-\d{2}-\d{2}/);
    await page.getByRole("button", { name: "This week" }).click();
    // Current week is the default → the param must DROP ("mode=week" contains no
    // "week=", so the negative regex can't false-positive on it).
    await expect(page).not.toHaveURL(/[?&]week=/);
    await expect(page).toHaveURL(/mode=week/);
  });

  test("card click opens the load drawer; Escape closes it", async ({ page }) => {
    await gotoWeek(page, ANCHOR_DAY);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // A plain click never crosses the PointerSensor's 5px activation distance,
    // so it falls through to onClick → the parent-owned LoadDrawer.
    await board(page).getByRole("button", { name: /^Load L-1001\./ }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("heading", { name: "Acme Freight", exact: true })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Copy load number L-1001", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("Enter on a focused card opens the drawer (keyboard split)", async ({ page }) => {
    await gotoWeek(page, ANCHOR_DAY);
    // press() focuses the card, then keydown Enter — must OPEN (Space is the
    // drag pickup key; if the sensor still owned Enter, no drawer would appear).
    await board(page).getByRole("button", { name: /^Load L-1001\./ }).press("Enter");
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("heading", { name: "Acme Freight", exact: true })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Copy load number L-1001", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("far-past week deep link shows the empty state with zero cards", async ({ page }) => {
    await gotoWeek(page, "2020-01-06"); // a Monday years before any seeded pickup
    await expect(board(page).getByText("No loads this week")).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
  });
});
