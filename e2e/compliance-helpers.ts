/**
 * Helpers for e2e/compliance-journey.spec.ts — kept separate so the spec
 * itself stays under the repo's ~600 LOC ceiling (AGENTS.md).
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import JSZip from "jszip";

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** "YYYY-MM-DD" (UTC, as produced by dayString below) -> the exact display
 *  text the kit DatePicker adapter renders/parses ("MMM D, YYYY" — see
 *  src/components/kit/date-picker.tsx's `format` default). Day has NO
 *  leading zero (dayjs's "D" token). */
export function displayFromDayString(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** Today (UTC midnight) + n days, as a "YYYY-MM-DD" day-string — matches the
 *  house date-day contract (src/lib/date-utils.ts). */
export function dayStringOffset(n: number, base: Date = new Date()): string {
  const start = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()));
  start.setUTCDate(start.getUTCDate() + n);
  return start.toISOString().slice(0, 10);
}

/** "YYYY-MM-DD" -> the text every OTHER compliance surface renders it as:
 *  src/lib/date-utils.ts's `formatDateUTC` with no options, i.e.
 *  `toLocaleDateString("en-US", { timeZone: "UTC" })` — numeric M/D/YYYY, no
 *  leading zeros (measured live: "Sep 18, 2026" is the DatePicker INPUT's own
 *  display format only; CategoryRow, the version History list, and
 *  ProfileDetails' License expiration all call formatDateUTC with its
 *  default options, which renders "9/18/2026"). */
export function numericDateFromDayString(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${m}/${d}/${y}`;
}

/** Drive the antd-backed kit DatePicker (an <input role=textbox>, aria-label
 *  from the `ariaLabel` prop): click it, type the exact display text the
 *  adapter itself would render for the target day-string, then Enter to
 *  confirm. Asserts the resulting displayed value round-trips so a
 *  mis-parsed date fails LOUDLY here rather than surfacing as a wrong
 *  expiresOn three steps later. */
export async function setKitDate(page: Page, input: Locator, day: string): Promise<void> {
  const display = displayFromDayString(day);
  await input.click();
  await input.fill(display);
  await input.press("Enter");
  // Belt-and-suspenders: if the popup is still open (Enter alone should
  // close it once a valid date is parsed), Escape closes it so it cannot
  // intercept the next click without reverting the just-entered value.
  if (await page.locator(".ant-picker-dropdown:visible").count()) {
    await page.keyboard.press("Escape");
  }
  await expect(input).toHaveValue(display);
}

export function railButton(page: Page, name: string): Locator {
  return page
    .getByRole("list", { name: "Driver list" })
    .getByRole("button", { name: new RegExp(name) });
}

export async function openDriverProfile(page: Page, name: string): Promise<void> {
  await page.goto("/drivers");
  await expect(railButton(page, name)).toBeVisible({ timeout: 10_000 });
  await railButton(page, name).click();
  await expect(page.getByTestId("driver-profile")).toBeVisible({ timeout: 10_000 });
}

export function docsRegion(page: Page): Locator {
  return page.getByRole("region", { name: "Driver documents" });
}

/** The one CategoryRow button whose label paragraph is EXACTLY `label` —
 *  substring filtering alone is ambiguous (e.g. "MVR" is a substring of
 *  "MVR consent"). */
export function categoryRow(scope: Locator, label: string): Locator {
  // The `has` locator MUST be page-scoped, not built off `scope` itself — a
  // `scope`-scoped `has` locator silently matches zero rows (measured; not a
  // documented Playwright constraint, just an empirical trap for this
  // combinator). `exact: true` disambiguates "MVR" from "MVR consent" (a
  // plain substring match would hit both rows).
  return scope.getByRole("button").filter({ has: scope.page().getByText(label, { exact: true }) });
}

export function drawerFor(page: Page, title: string): Locator {
  return page.locator(".ant-drawer-content-wrapper:visible").filter({ hasText: title });
}

/** Close the open DocumentVersionDrawer via its icon-only close button
 *  (measured: Escape does NOT dismiss it, and clicking the mask can land on
 *  a stacked ant-notification toast instead — the close button is the one
 *  reliable affordance). Waits for the drawer to actually leave the DOM so
 *  the next row-click cannot be intercepted by a still-animating overlay. */
export async function closeDrawer(page: Page): Promise<void> {
  await page.locator(".ant-drawer-close:visible").first().click();
  await expect(page.locator(".ant-drawer-content-wrapper:visible")).toHaveCount(0, {
    timeout: 10_000,
  });
}

/**
 * DB-truth mirror of src/lib/compliance-expiring.ts's core WHERE, scoped to
 * one org. Deliberately re-derived here (not imported — that module does
 * `import "server-only"` + `withOrg`, which this Node-side Playwright process
 * cannot run) so the spec can assert the UI's Expiring tab against an
 * independent count, not the same code path it is testing.
 */
export async function countCurrentExpiringVersions(
  prisma: PrismaClient,
  orgId: string,
  days: number,
  now: Date = new Date()
): Promise<number> {
  const windowEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  windowEnd.setUTCDate(windowEnd.getUTCDate() + days + 1);
  return prisma.complianceDocVersion.count({
    where: {
      orgId,
      supersededAt: null,
      expiresOn: { not: null, lt: windowEnd },
      doc: { orgId, archivedAt: null },
    },
  });
}

/** Download an <a href> that streams a ZIP (never a fetch — the DOT export
 *  route is a plain link), unzip it in-memory, and return the manifest.csv
 *  text plus the full set of entry paths (so a test can assert "no PDF
 *  entries" as directly as "these categories are present"). */
export async function downloadAndUnzip(
  page: Page,
  trigger: Locator
): Promise<{ manifestCsv: string; entries: string[] }> {
  const [download] = await Promise.all([page.waitForEvent("download"), trigger.click()]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    if (!stream) return reject(new Error("download had no stream"));
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => resolve());
    stream.on("error", reject);
  });
  const zip = await JSZip.loadAsync(Buffer.concat(chunks));
  const manifestCsv = await zip.file("manifest.csv")!.async("string");
  return { manifestCsv, entries: Object.keys(zip.files) };
}

/** The "Archived" collapsed section within a DocumentSlotsTable scope
 *  (docsRegion or a compliance-page tabpanel) — archiving a slot FREES the
 *  category for a brand-new active slot, so a category can legitimately
 *  appear TWICE at once (an empty active row + its archived history row);
 *  scoping to this section disambiguates categoryRow() for the archived
 *  one. */
export function archivedSection(scope: Locator): Locator {
  return scope
    .locator("section")
    .filter({ has: scope.page().getByRole("heading", { name: "Archived" }) });
}
