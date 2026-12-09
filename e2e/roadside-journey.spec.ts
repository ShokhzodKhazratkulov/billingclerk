/**
 * Roadside inspection register journey (Wave B tree 2 self-smoke, SAF-5,
 * ARCH-SPEC-tree2 §8.18 / METHOD.md gate 7).
 *
 * A real browser, real Next.js routes, real Postgres: sidebar → the empty
 * register → New inspection (report TX-2026-000123, date, time 14:35,
 * Level 1, the seeded "Test Driver", a truck) → the row appears Open at
 * $0.00 with no OOS badge → one OOS $500.00 violation typed in DOLLARS →
 * the row flips to OOS / $500.00 (the C-2 beat, RENDERED from the
 * server-derived rollup) → Certify disabled with the uncorrected count →
 * Mark corrected → Certify with a note → "Correction certified" +
 * "Certified by <email>" → Add violation frozen → Close → Archive → the row
 * leaves the default list → the SAME report number is accepted again (C-1,
 * rendered) → the ?inspection= deep link opens the drawer.
 *
 * Isolated tenant (e2e/fixtures.ts). D-9 measured: the seeded org has no
 * truck and fleet-asset writes are settings-gated, so the truck is seeded
 * directly (the compliance-journey raw-fixture precedent). R2 is not
 * configured locally, so the report-upload step is SKIPPED with a reason
 * annotation, never silently. Cleanup of THIS spec's rows runs in
 * afterEach BEFORE the fixture's org teardown: RoadsideInspection.driver is
 * onDelete: Restrict (roadside-blocks-driver-delete.db.test.ts, C-28).
 */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { test, expect, db } from "./fixtures";
import { setKitDate, dayStringOffset } from "./compliance-helpers";

const REPORT = "TX-2026-000123";
const DRIVER = "Test Driver";
const TRUCK = "T-101";

function drawer(page: import("@playwright/test").Page) {
  return page.locator(".ant-drawer-content-wrapper:visible");
}

async function pickOption(page: import("@playwright/test").Page, combobox: import("@playwright/test").Locator, text: string) {
  await combobox.click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: new RegExp(`^${text}$`) }).click();
}

test.describe("Roadside inspection register journey", () => {
  test.afterEach(async ({ seeded }) => {
    // Raw SQL, not the Prisma delegates: NO_DIRECT_ROADSIDE_WRITE bans
    // roadsideInspection/roadsideViolation writes outside write.ts, rightly;
    // this is test-only teardown of rows THIS SPEC created.
    await db().$executeRaw`DELETE FROM "RoadsideViolation" WHERE "orgId" = ${seeded.orgId}`;
    await db().$executeRaw`DELETE FROM "RoadsideInspection" WHERE "orgId" = ${seeded.orgId}`;
    await db().$executeRaw`DELETE FROM "Truck" WHERE "orgId" = ${seeded.orgId}`;
  });

  test("register: create, OOS $500 violation → derived rollup, certify, close, archive, re-use the number, deep link", async ({ isolatedContext, seeded }) => {
    const page = await isolatedContext.newPage();
    let inspectionId = "";

    await test.step("0. seed a truck (D-9: fleet-asset writes are settings-gated in a fresh org)", async () => {
      await db().truck.create({ data: { orgId: seeded.orgId, unitNumber: TRUCK } });
    });

    await test.step("1. sidebar shows Roadside; /safety/roadside renders the empty register", async () => {
      await page.goto("/safety/roadside");
      await expect(page.getByRole("heading", { name: "Roadside inspections" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("link", { name: "Roadside" })).toBeVisible();
      await expect(page.getByText("No roadside inspections")).toBeVisible({ timeout: 10_000 });
    });

    await test.step("2. New inspection: report number, date, time, Level 1, driver, truck → row Open / $0.00 / no OOS", async () => {
      await page.getByRole("button", { name: "New inspection" }).click();
      const d = drawer(page);
      await expect(d).toBeVisible();
      await d.getByRole("textbox", { name: "Report number" }).fill(REPORT);
      await setKitDate(page, d.getByRole("textbox", { name: "Inspection date" }), dayStringOffset(-1));
      await d.getByRole("textbox", { name: "Time (as written)" }).fill("14:35");
      await pickOption(page, d.getByRole("combobox", { name: "Driver", exact: true }), DRIVER);
      await pickOption(page, d.getByRole("combobox", { name: "Power unit" }), TRUCK);
      // The POST's own status is the evidence — a toast text can be a stale
      // one from an earlier step (measured: the first run of this spec read
      // the step-2 toast in step 7 and checked the DB before the commit).
      const created = page.waitForResponse((r) => r.url().endsWith("/api/safety/roadside") && r.request().method() === "POST");
      await d.getByRole("button", { name: "Save inspection" }).click();
      expect((await created).status()).toBe(201);
      await expect(d).toContainText(`Report ${REPORT}`, { timeout: 10_000 });

      const rows = await db().roadsideInspection.findMany({ where: { orgId: seeded.orgId } });
      expect(rows).toHaveLength(1);
      inspectionId = rows[0].id;
      expect(rows[0]).toMatchObject({ reportNumber: REPORT, level: 1, inspectionTime: "14:35", outOfService: false, totalFineCents: 0, status: "Open" });

      const body = page.getByRole("region", { name: "Scrollable data table" }).first();
      const row = body.locator("tbody tr:visible").first();
      await expect(row).toContainText(REPORT, { timeout: 10_000 });
      await expect(row).toContainText(DRIVER);
      await expect(row).toContainText(TRUCK);
      await expect(row).toContainText("$0.00");
      await expect(row).toContainText("Open");
      await expect(row).not.toContainText("OOS");
    });

    await test.step("3. add an OOS violation with a $500.00 fine typed in DOLLARS → the row and drawer show OOS / $500.00 (C-2, rendered)", async () => {
      const d = drawer(page);
      await d.getByRole("button", { name: "Add violation" }).click();
      await d.getByRole("textbox", { name: "CFR section" }).fill("393.75(a)(1)");
      await d.getByRole("textbox", { name: "Description" }).fill("Tire tread depth below 2/32 on steer axle");
      await d.getByRole("switch", { name: "Out of service" }).click();
      await d.getByRole("textbox", { name: "Fine (USD)" }).fill("$500.00");
      await d.getByRole("button", { name: "Record violation" }).click();
      await expect(page.getByText("Violation added", { exact: true })).toBeVisible({ timeout: 10_000 });

      const rollup = d.getByTestId("roadside-rollup");
      await expect(rollup).toContainText("Out of service", { timeout: 10_000 });
      await expect(rollup).toContainText("$500.00");
      const stored = await db().roadsideInspection.findUniqueOrThrow({ where: { id: inspectionId } });
      expect(stored).toMatchObject({ outOfService: true, totalFineCents: 50000 });

      const row = page.getByRole("region", { name: "Scrollable data table" }).first().locator("tbody tr:visible").first();
      await expect(row).toContainText("OOS", { timeout: 10_000 });
      await expect(row).toContainText("$500.00");
    });

    await test.step("4. Certify is disabled with the uncorrected count; Mark corrected enables it", async () => {
      const d = drawer(page);
      const certify = d.getByRole("button", { name: "Certify correction" });
      await expect(certify).toBeDisabled();
      await expect(certify).toHaveAttribute("title", "1 violation(s) not yet corrected");
      await d.getByRole("button", { name: "Mark corrected" }).click();
      await expect(page.getByText("Violation updated", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(d.getByText(/^Corrected /)).toBeVisible({ timeout: 10_000 });
      await expect(certify).toBeEnabled({ timeout: 10_000 });
    });

    await test.step("5. Certify with a note → 'Correction certified' badge, 'Certified by <email>' line, Add violation frozen", async () => {
      const d = drawer(page);
      await d.getByRole("textbox", { name: "Certification note" }).fill("Steer tires replaced");
      await d.getByRole("button", { name: "Certify correction" }).click();
      await expect(page.getByText("Correction certified", { exact: true }).first()).toBeVisible({ timeout: 10_000 });
      await expect(d.getByText(`Certified by ${seeded.email}`)).toBeVisible({ timeout: 10_000 });
      await expect(d).toContainText("Steer tires replaced");
      const add = d.getByRole("button", { name: "Add violation" });
      await expect(add).toBeDisabled();
      await expect(add).toHaveAttribute("title", "Violations are frozen once the correction is certified");
      const stored = await db().roadsideInspection.findUniqueOrThrow({ where: { id: inspectionId } });
      expect(stored.status).toBe("CorrectionCertified");
      expect(stored.certifiedByEmail).toBe(seeded.email);
    });

    await test.step("6. Close → Closed; Archive → the row leaves the default list", async () => {
      const d = drawer(page);
      await d.getByRole("button", { name: "Close inspection" }).click();
      await expect(page.getByRole("status").getByText("Closed", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(d.getByTestId("roadside-rollup")).toContainText("Closed", { timeout: 10_000 });
      await d.getByRole("button", { name: "Archive" }).click();
      await clickAntDialogButton(page.getByRole("alertdialog"), "Archive");
      await expect(page.getByRole("status").getByText("Archived", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(d).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByText("No roadside inspections")).toBeVisible({ timeout: 10_000 });
      const stored = await db().roadsideInspection.findUniqueOrThrow({ where: { id: inspectionId } });
      expect(stored.archivedAt).not.toBeNull();
    });

    await test.step("7. a NEW inspection with the SAME report number succeeds (C-1 partial unique, rendered)", async () => {
      await page.getByRole("button", { name: "New inspection" }).click();
      const d = drawer(page);
      await d.getByRole("textbox", { name: "Report number" }).fill(REPORT);
      await setKitDate(page, d.getByRole("textbox", { name: "Inspection date" }), dayStringOffset(0));
      await pickOption(page, d.getByRole("combobox", { name: "Driver", exact: true }), DRIVER);
      const recreated = page.waitForResponse((r) => r.url().endsWith("/api/safety/roadside") && r.request().method() === "POST");
      await d.getByRole("button", { name: "Save inspection" }).click();
      const recreatedRes = await recreated;
      expect(recreatedRes.status(), await recreatedRes.text()).toBe(201);
      await expect(d).toContainText(`Report ${REPORT}`, { timeout: 10_000 });
      const active = await db().roadsideInspection.findMany({ where: { orgId: seeded.orgId, reportNumber: REPORT, archivedAt: null } });
      expect(active).toHaveLength(1);
      expect(active[0].id).not.toBe(inspectionId);
      await page.locator(".ant-drawer-close:visible").first().click();
      await expect(drawer(page)).toHaveCount(0, { timeout: 10_000 });
    });

    await test.step("8. the ?inspection= deep link (the audit-activity link) opens the archived report's drawer read-only", async () => {
      await page.goto(`/safety/roadside?inspection=${encodeURIComponent(inspectionId)}`);
      const d = drawer(page);
      await expect(d).toBeVisible({ timeout: 15_000 });
      await expect(d).toContainText(`Report ${REPORT}`, { timeout: 10_000 });
      await expect(d.getByRole("button", { name: "Restore" })).toBeVisible();
      await expect(d.getByRole("button", { name: "Add violation" })).toBeDisabled();
      await expect(d.getByRole("button", { name: "Add violation" })).toHaveAttribute("title", "Archived");
      await expect(d.getByRole("textbox", { name: "Report number" })).toHaveValue(REPORT);
      await expect(d.getByRole("textbox", { name: "Report number" })).toBeDisabled();
      await expect(d).toContainText("Tire tread depth below 2/32 on steer axle");
      await expect(d).toContainText("$500.00");
      await expect(d).toContainText("No report attached");
    });

    await test.step("9. report upload — SKIPPED: R2 is not configured in this local run", async () => {
      test.info().annotations.push({
        type: "skip-reason",
        description:
          "Report-scan upload skipped: isStorageConfigured() is false locally (no R2_* env), so POST " +
          "/api/safety/roadside/[id]/report answers 503 by design. The route's PUT-before-withOrg / " +
          "compensate / delete-previous-after-commit order is pinned by report/route.test.ts.",
      });
    });
  });
});
