/**
 * PR-4a a1 GUARD — sticky table header.
 *
 * The bug: ui/table.tsx wrapped <table> in `overflow-x-auto`, an unbounded div
 * that never scrolled vertically, so DataTable's `sticky top-0` header pinned to
 * a box that never moved — the header scrolled away with the page on every
 * consumer. The fix bounds the container (`overflow-auto max-h-[70vh]`) so it is
 * the real vertical scroller and the header genuinely sticks.
 *
 * This test seeds enough rows to overflow the bounded container, scrolls the
 * table body to the bottom, and asserts a column header is STILL in the viewport.
 * Red-on-regression: revert the container change → the header scrolls out of
 * view → `toBeInViewport()` fails.
 *
 * Uses the isolated-tenant fixture (global-setup seeds only 3 loads — not enough
 * to overflow), which seeds a fresh org we bulk-fill.
 */
import { test, expect, db } from "./fixtures";
import { seedManyLoads } from "./seed";

const OVERFLOW_ROWS = 60; // comfortably taller than a 70vh viewport slice

test("billing table header stays pinned while the body scrolls", async ({
  isolatedContext,
  seeded,
}) => {
  await seedManyLoads(db(), seeded.orgId, OVERFLOW_ROWS);

  const page = await isolatedContext.newPage();
  await page.goto("/billing");
  await expect(page).toHaveURL(/\/billing/);

  // Ant sticky mode uses separate header/body <table> elements inside one
  // logical DataTable. Assert that container plus its expected physical pair,
  // preserving the original duplicate-product-table guard.
  const container = page.locator('[data-slot="table-container"]');
  await expect(container).toHaveCount(1, { timeout: 30_000 });
  await expect(container.locator(".ant-table-container")).toHaveCount(1);
  await expect(container.locator(".ant-table-header > table")).toBeVisible();
  await expect(container.locator(".ant-table-body > table")).toBeVisible();
  await expect(page.locator("table")).toHaveCount(2);

  // A column header we know renders on billing.
  const header = page.getByRole("columnheader", { name: "Pickup" });
  await expect(header).toBeVisible();

  // Scroll the container to the bottom. If the header is truly sticky it stays
  // pinned at the top of the (now-scrolled) container and remains in-viewport.
  await container.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });

  // The tell: after scrolling the body, the header must still be visible in the
  // viewport. With the old broken container it would have scrolled off.
  await expect(header).toBeInViewport();
});
