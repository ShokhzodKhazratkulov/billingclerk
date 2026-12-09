/**
 * Compliance document journey (Wave A tree 1 self-smoke, PR #430 / 52a1503e).
 *
 * A real browser, real Next.js routes, real Postgres — the repo's
 * "self-smoke the real user journey" step for the compliance document spine
 * (FND-1) that replaced the old DriverDocument table (client stopped
 * selecting it in release 1, PR #435; table dropped in release 2, migration
 * 20260829160000): driver profile ->
 * DocumentSlotsTable -> DocumentVersionDrawer -> /api/compliance/documents*,
 * plus the fleet-wide /compliance Expiring/Drivers/Company tabs and the DOT
 * ZIP export.
 *
 * Isolated tenant (e2e/fixtures.ts's `test`): one driver ("Test Driver",
 * seeded by seedSession's withSampleData) in a fresh org, torn down after the
 * test. This case deliberately records METADATA-ONLY versions (fileKey: null)
 * and asserts their manifest-only DOT export, whether or not storage is
 * configured. It does not certify PDF inclusion for file-backed versions.
 *
 * One long test, ordered as a single narrative via test.step (steps share
 * mutable state — a category's slot/version created in an earlier step is
 * read by a later one), matching the driver-retire.spec.ts /
 * payment-terms.spec.ts pattern for a single end-to-end flow. A dedicated
 * compliance-table cleanup runs in afterEach, BEFORE the `seeded` fixture's
 * own org teardown: ComplianceDoc.driver is `onDelete: Restrict`
 * (compliance-driver-delete-restrict.db.test.ts, C-28), so leaving compliance
 * rows behind for cleanupSession's cascade to discover would risk exactly the
 * FK failure that guard exists to prove.
 */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { test, expect, db } from "./fixtures";
import {
  openDriverProfile,
  docsRegion,
  categoryRow,
  archivedSection,
  drawerFor,
  closeDrawer,
  setKitDate,
  dayStringOffset,
  numericDateFromDayString,
  countCurrentExpiringVersions,
  downloadAndUnzip,
} from "./compliance-helpers";
import { signSessionCookie } from "./seed";
import { randomBytes } from "node:crypto";

const DRIVER = "Test Driver";

test.describe("Compliance document journey", () => {
  test.afterEach(async ({ seeded }) => {
    // See header comment: must run BEFORE the seeded-fixture org teardown.
    // Raw SQL, not the Prisma model client: eslint's NO_DIRECT_COMPLIANCE_WRITE
    // selector (eslint.config.mjs) bans complianceDoc[Version].{create,update,
    // delete,...} everywhere except the single writer (src/lib/compliance/
    // write.ts) — rightly so for PRODUCT code, since that guard is what keeps
    // the consent gate (C-2) and lock order (C-57) from growing a second entry
    // point. This is test-only teardown of rows THIS SPEC created, never
    // shipped, so it takes the same raw-SQL escape hatch the compliance
    // db-test files already use for setup/teardown rather than asking for a
    // carve-out in the shared rule.
    await db().$executeRaw`DELETE FROM "ComplianceDocVersion" WHERE "orgId" = ${seeded.orgId}`;
    await db().$executeRaw`DELETE FROM "ComplianceDoc" WHERE "orgId" = ${seeded.orgId}`;
  });

  test("driver DQ file: consent gate, supersede, archive/restore, DOT export, expiring tab", async ({
    isolatedContext,
    seeded,
  }) => {
    // Hosted traces finished every UI assertion near the 30s test deadline;
    // this complete document lifecycle also owns a second session and cleanup.
    // Keep each assertion's existing deadline while budgeting the whole flow.
    test.setTimeout(60_000);
    const page = await isolatedContext.newPage();
    let driverId = "";

    await test.step("1-2. seed + open profile: MVR missing-consent, MedicalCard/CDL not on file", async () => {
      await openDriverProfile(page, DRIVER);
      const rows = await db().driver.findMany({ where: { orgId: seeded.orgId, name: DRIVER } });
      expect(rows).toHaveLength(1);
      driverId = rows[0].id;

      const docs = docsRegion(page);
      await expect(docs.getByText("CDL", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(categoryRow(docs, "CDL")).toContainText("Not on file");
      await expect(categoryRow(docs, "Medical card")).toContainText("Not on file");
      await expect(categoryRow(docs, "MVR")).toContainText("Missing consent");
      await expect(categoryRow(docs, "MVR consent")).toContainText("Not on file");

      // No CDL recorded yet: the profile points at the anchor instead of a
      // bare "—" (F-2/L4-F7) — the delegated journey's "shows —" reads as
      // this affordance in the shipped UI.
      const card = page.getByTestId("driver-profile");
      await expect(card.getByRole("link", { name: "Record CDL" })).toBeVisible();
    });

    const medCardDay20 = dayStringOffset(20);

    await test.step("3. record Medical card v1 (+20d) — expiring-soon badge; CDL unaffected", async () => {
      const docs = docsRegion(page);
      await categoryRow(docs, "Medical card").click();
      const drawer = drawerFor(page, "Medical card");
      await expect(drawer).toBeVisible();
      await setKitDate(page, drawer.getByRole("textbox", { name: "Expiration date" }), medCardDay20);
      await drawer.getByRole("button", { name: "Save version" }).click();
      await expect(drawer.getByText("Current", { exact: true })).toBeVisible();
      await closeDrawer(page);

      await expect(categoryRow(docs, "Medical card")).toContainText("Expiring soon");
      await expect(categoryRow(docs, "Medical card")).toContainText(
        numericDateFromDayString(medCardDay20)
      );
      // CDL still untouched by the Medical card write.
      await expect(categoryRow(docs, "CDL")).toContainText("Not on file");
      await expect(
        page.getByTestId("driver-profile").getByRole("link", { name: "Record CDL" })
      ).toBeVisible();
    });

    const cdlDay400 = dayStringOffset(400);

    await test.step("4. record CDL v1 (+400d) — profile License expiration reads the spine", async () => {
      const docs = docsRegion(page);
      await categoryRow(docs, "CDL").click();
      const drawer = drawerFor(page, "CDL");
      await expect(drawer).toBeVisible();
      await setKitDate(page, drawer.getByRole("textbox", { name: "Expiration date" }), cdlDay400);
      await drawer.getByRole("button", { name: "Save version" }).click();
      await expect(drawer.getByText("Current", { exact: true })).toBeVisible();
      await closeDrawer(page);

      const card = page.getByTestId("driver-profile");
      await expect(card.getByRole("link", { name: "Record CDL" })).toHaveCount(0);
      const licenseRow = card.locator("text=License expiration").locator("xpath=ancestor::div[1]");
      await expect(licenseRow).toContainText(numericDateFromDayString(cdlDay400));
    });

    await test.step("5a. Expiring tab (30d) BEFORE renewal: exactly the Medical card row", async () => {
      const expectedCount = await countCurrentExpiringVersions(db(), seeded.orgId, 30);
      expect(expectedCount).toBe(1);

      await page.goto("/compliance");
      await expect(page.getByRole("heading", { name: "Expiring documents", exact: true })).toBeVisible({
        timeout: 15_000,
      });
      // Two DataTables share this page (Expiring documents + the inspections
      // list below it); each renders a sticky header-clone <table> alongside
      // the real scrollable body (dispatch-table.spec.ts's "2 physical
      // tables per DataTable" note) — a bare "tbody tr" over-matches BOTH
      // tables' header AND body rows. The REAL data rows live inside the
      // FIRST "Scrollable data table" region (Expiring renders above
      // Inspections in the DOM).
      const expiringBody = page.getByRole("region", { name: "Scrollable data table" }).first();
      const rows = expiringBody.locator("tbody tr:visible");
      await expect(rows).toHaveCount(1, { timeout: 10_000 });
      await expect(rows.first()).toContainText(DRIVER);
      await expect(rows.first()).toContainText("Medical card");
      await expect(rows.first()).toContainText("20d");
    });

    await test.step("5b. MVR refused (missing consent); Agreement Save disabled until Signed; then MVR succeeds", async () => {
      await openDriverProfile(page, DRIVER);
      const docs = docsRegion(page);

      // Attempt to record MVR before its consent — server refuses 422.
      await categoryRow(docs, "MVR").click();
      const mvrDrawer = drawerFor(page, "MVR");
      await expect(mvrDrawer).toBeVisible();
      const mvrDay = dayStringOffset(100);
      await setKitDate(page, mvrDrawer.getByRole("textbox", { name: "Expiration date" }), mvrDay);
      await mvrDrawer.getByRole("button", { name: "Save version" }).click();
      // BUG-1 FIXED (docs/DEFECT_LOG.md C-27, D-2026-0829-1): the refusal
      // toast now reads the structured error (RequestJsonError.code/.detail)
      // instead of re-parsing .message as JSON, so the intended friendly
      // sentence — naming the specific consent agreement — actually reaches
      // the operator.
      await expect(
        page.getByText("A signed MvrConsent is required before this can be recorded.", {
          exact: true,
        })
      ).toBeVisible({ timeout: 10_000 });
      const beforeConsent = await db().complianceDocVersion.count({
        where: { orgId: seeded.orgId, doc: { orgId: seeded.orgId, driverId, category: "MVR" } },
      });
      expect(beforeConsent).toBe(0);
      await closeDrawer(page);

      // MvrConsent (Agreement): Save is disabled until a Signed date exists.
      await categoryRow(docs, "MVR consent").click();
      const consentDrawer = drawerFor(page, "MVR consent");
      await expect(consentDrawer).toBeVisible();
      const saveBtn = consentDrawer.getByRole("button", { name: "Save version" });
      await expect(saveBtn).toBeDisabled();
      await expect(consentDrawer.getByText(/signed date is required/i)).toBeVisible();
      await setKitDate(
        page,
        consentDrawer.getByRole("textbox", { name: "Signed date" }),
        dayStringOffset(0)
      );
      await expect(saveBtn).toBeEnabled();
      await saveBtn.click();
      await expect(consentDrawer.getByText("Current", { exact: true })).toBeVisible();
      await closeDrawer(page);
      await expect(categoryRow(docs, "MVR consent")).toContainText("Current");

      // MVR now succeeds.
      await categoryRow(docs, "MVR").click();
      const mvrDrawer2 = drawerFor(page, "MVR");
      await expect(mvrDrawer2).toBeVisible();
      await setKitDate(page, mvrDrawer2.getByRole("textbox", { name: "Expiration date" }), mvrDay);
      await mvrDrawer2.getByRole("button", { name: "Save version" }).click();
      await expect(mvrDrawer2.getByText("Current", { exact: true })).toBeVisible();
      await closeDrawer(page);
      await expect(categoryRow(docs, "MVR")).toContainText("Current");

      const afterConsent = await db().complianceDocVersion.count({
        where: {
          orgId: seeded.orgId,
          supersededAt: null,
          doc: { orgId: seeded.orgId, driverId, category: "MVR" },
        },
      });
      expect(afterConsent).toBe(1);
    });

    const medCardDay365 = dayStringOffset(365);

    await test.step("6. renewal recorded with the drawer OPEN: live supersede, no reload", async () => {
      const docs = docsRegion(page);
      await categoryRow(docs, "Medical card").click();
      const drawer = drawerFor(page, "Medical card");
      await expect(drawer).toBeVisible();
      // History shows exactly the v1 version, badged Current, BEFORE the renewal.
      const historyItems = drawer.locator("ul > li");
      await expect(historyItems).toHaveCount(1);
      await expect(historyItems.first()).toContainText("Current");
      await expect(historyItems.first()).toContainText(numericDateFromDayString(medCardDay20));

      // Record the renewal WITHOUT closing the drawer.
      await setKitDate(page, drawer.getByRole("textbox", { name: "Expiration date" }), medCardDay365);
      await drawer.getByRole("button", { name: "Save version" }).click();

      // Live update, same open drawer: 2 versions, old Superseded / new Current.
      // Multiple successful writes may leave multiple "Recorded" notices;
      // the saved history is the authoritative completion signal.
      await expect(historyItems).toHaveCount(2, { timeout: 10_000 });
      const old = historyItems.filter({ hasText: numericDateFromDayString(medCardDay20) });
      const fresh = historyItems.filter({ hasText: numericDateFromDayString(medCardDay365) });
      await expect(old).toContainText("Superseded");
      await expect(fresh).toContainText("Current");
      await closeDrawer(page);
    });

    await test.step("7. Expiring tab AFTER renewal: the superseded row is gone, none resurrected", async () => {
      const expectedCount = await countCurrentExpiringVersions(db(), seeded.orgId, 30);
      expect(expectedCount).toBe(0);

      await page.goto("/compliance");
      await expect(page.getByRole("heading", { name: "Expiring documents", exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText("No expiring documents")).toBeVisible({ timeout: 10_000 });
      // The antd Table still renders ONE placeholder <tr> for its empty
      // state (the emptyState node, not a data row) — assert on CONTENT
      // (no driver/category leaked into it), not a bare row count of 0.
      const expiringBody = page.getByRole("region", { name: "Scrollable data table" }).first();
      const visibleRows = expiringBody.locator("tbody tr:visible");
      await expect(visibleRows).toHaveCount(1);
      await expect(visibleRows.first()).toContainText("No expiring documents");
      await expect(visibleRows.first()).not.toContainText("Medical card");
    });

    await test.step("Drivers tab mirrors the profile's slots", async () => {
      await page.getByRole("tab", { name: "Drivers" }).click();
      await page.getByRole("combobox", { name: "Driver" }).click();
      await page
        .locator(".ant-select-dropdown:visible .ant-select-item-option")
        .filter({ hasText: new RegExp(`^${DRIVER}$`) })
        .click();
      const panel = page.getByRole("tabpanel", { name: "Drivers" });
      await expect(panel.getByText("CDL", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(categoryRow(panel, "CDL")).toContainText("Current");
      await expect(categoryRow(panel, "Medical card")).toContainText("Current");
      await expect(categoryRow(panel, "MVR")).toContainText("Current");
      await expect(categoryRow(panel, "MVR consent")).toContainText("Current");
      await expect(categoryRow(panel, "Clearinghouse query")).toContainText("Missing consent");
      await expect(categoryRow(panel, "PSP report")).toContainText("Missing consent");
    });

    await test.step("Company tab: three Org rows, none on file", async () => {
      await page.getByRole("tab", { name: "Company" }).click();
      const panel = page.getByRole("tabpanel", { name: "Company" });
      await expect(panel.getByText("MC certificate", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(categoryRow(panel, "MC certificate")).toContainText("Not on file");
      await expect(categoryRow(panel, "Certificate of insurance")).toContainText("Not on file");
      await expect(categoryRow(panel, "Other company document")).toContainText("Not on file");
    });

    let cdlVersionId = "";

    await test.step("8. archive CDL (admin) then restore — same version survives", async () => {
      const beforeSlot = await db().complianceDoc.findFirstOrThrow({
        where: { orgId: seeded.orgId, driverId, category: "CDL", archivedAt: null },
        include: { versions: { where: { supersededAt: null } } },
      });
      cdlVersionId = beforeSlot.versions[0]!.id;

      await openDriverProfile(page, DRIVER);
      const docs = docsRegion(page);
      await categoryRow(docs, "CDL").click();
      const drawer = drawerFor(page, "CDL");
      await expect(drawer).toBeVisible();
      await drawer.getByRole("button", { name: "Archive category" }).click();
      await clickAntDialogButton(page.getByRole("alertdialog"), "Archive");
      await expect(page.getByRole("status").getByText("Archived", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(drawer).toHaveCount(0);

      // Archiving FREES the category: the Documents section now shows a
      // brand-new, empty "CDL" row (Not on file) alongside the historical
      // row parked under "Archived" — categoryRow() must be scoped to the
      // Archived section to disambiguate the two same-labelled buttons.
      const archived = archivedSection(docs);
      const archivedCdlRow = categoryRow(archived, "CDL");
      await expect(archivedCdlRow).toContainText("Archived", { timeout: 10_000 });
      const freshActiveRow = docs.getByRole("button").filter({
        has: docs.page().getByText("CDL", { exact: true }),
      }).filter({ hasNotText: "Archived" });
      await expect(freshActiveRow).toContainText("Not on file");
      await expect(
        page.getByTestId("driver-profile").getByRole("link", { name: "Record CDL" })
      ).toBeVisible();

      await archivedCdlRow.click();
      const archivedDrawer = drawerFor(page, "CDL");
      await expect(archivedDrawer).toBeVisible();
      await expect(archivedDrawer.getByRole("button", { name: "Save version" })).toHaveCount(0);
      await archivedDrawer.getByRole("button", { name: "Restore category" }).click();
      await clickAntDialogButton(page.getByRole("alertdialog"), "Restore");
      await expect(page.getByRole("status").getByText("Restored", { exact: true })).toBeVisible({ timeout: 10_000 });

      // The restore invalidates the same query the archive step did (and that
      // one settled fast every time) — but retrying on the Archived section
      // clearing FIRST, before asserting the merged-back-to-one active row,
      // measurably closes a race the bare "Current" assertion alone hit
      // (strict-mode violation: both the stale archived row and the restored
      // active row visible at once) roughly 1 in 3 local runs.
      await expect(categoryRow(archived, "CDL")).toHaveCount(0, { timeout: 10_000 });
      await expect(categoryRow(docs, "CDL")).toContainText("Current", { timeout: 10_000 });
      const afterSlot = await db().complianceDoc.findFirstOrThrow({
        where: { orgId: seeded.orgId, driverId, category: "CDL", archivedAt: null },
        include: { versions: { where: { supersededAt: null } } },
      });
      expect(afterSlot.versions[0]!.id).toBe(cdlVersionId);
    });

    await test.step("9. profile Edit -> Save with no changes -> 200, no licenseExpiration in the wire body", async () => {
      const card = page.getByTestId("driver-profile");
      await card.getByRole("button", { name: "Edit", exact: true }).click();
      const putPromise = page.waitForRequest(
        (r) => r.url().includes("/api/drivers") && r.method() === "PUT"
      );
      const respPromise = page.waitForResponse(
        (r) => r.url().includes("/api/drivers") && r.request().method() === "PUT"
      );
      await card.getByRole("button", { name: "Save profile" }).click();
      const [req, resp] = await Promise.all([putPromise, respPromise]);
      expect(resp.status()).toBe(200);
      const body = req.postDataJSON() as Record<string, unknown>;
      expect(Object.keys(body)).not.toContain("licenseExpiration");
      await expect(card.getByRole("button", { name: "Edit", exact: true })).toBeVisible({
        timeout: 10_000,
      });
    });

    await test.step("10. metadata-only DOT export: ZIP downloads and lists current versions", async () => {
      const card = page.getByTestId("driver-profile");
      const zipButton = card.getByRole("link", { name: /DOT ZIP/ });
      await expect(zipButton).toBeVisible();
      const { manifestCsv, entries } = await downloadAndUnzip(page, zipButton);

      for (const category of ["CDL", "MedicalCard", "MVR", "MvrConsent"]) {
        expect(manifestCsv).toContain(category);
      }
      // Every manifest data row says "No" under File included — metadata-only
      // versions deliberately recorded without file attachments.
      const dataLines = manifestCsv.split("\n").slice(1).filter(Boolean);
      expect(dataLines.length).toBeGreaterThanOrEqual(4);
      for (const line of dataLines) {
        expect(line).toMatch(/,No,/);
      }
      const documentEntries = entries.filter((e) => e.startsWith("documents/"));
      expect(documentEntries).toHaveLength(0);
      test.info().annotations.push({
        type: "coverage",
        description:
          "This scenario verifies metadata-only versions (fileKey: null) and their " +
          "manifest-only DOT export. PDF inclusion for file-backed compliance " +
          "versions is outside this scenario's coverage.",
      });
    });

    await test.step("11. a readonly session can read /compliance but has no write affordances", async () => {
      const secret = process.env.BETTER_AUTH_SECRET as string;
      const suffix = randomBytes(6).toString("hex");
      const readonlyUser = await db().user.create({
        data: { email: `e2e-ro-${suffix}@example.test`, name: "E2E Readonly", emailVerified: true },
      });
      await db().userOrganization.create({
        data: { userId: readonlyUser.id, orgId: seeded.orgId, role: "readonly", status: "active" },
      });
      const sessionToken = randomBytes(32).toString("hex");
      await db().session.create({
        data: { token: sessionToken, userId: readonlyUser.id, expiresAt: new Date(Date.now() + 3_600_000) },
      });
      const cookieValue = await signSessionCookie(sessionToken, secret);

      const roContext = await isolatedContext.browser()!.newContext({ storageState: undefined });
      const { hostname } = new URL(page.url());
      await roContext.addCookies([
        {
          name: seeded.cookieName,
          value: cookieValue,
          domain: hostname,
          path: "/",
          httpOnly: true,
          secure: false,
          sameSite: "Lax",
          expires: Math.floor(Date.now() / 1000) + 3_600,
        },
      ]);
      const roPage = await roContext.newPage();
      try {
        await roPage.goto("/compliance");
        await expect(roPage.getByRole("heading", { name: "Expiring documents", exact: true })).toBeVisible({
          timeout: 15_000,
        });
        await roPage.getByRole("tab", { name: "Drivers" }).click();
        await roPage.getByRole("combobox", { name: "Driver" }).click();
        await roPage
          .locator(".ant-select-dropdown:visible .ant-select-item-option")
          .filter({ hasText: new RegExp(`^${DRIVER}$`) })
          .click();
        const panel = roPage.getByRole("tabpanel", { name: "Drivers" });
        await expect(panel.getByText("CDL", { exact: true })).toBeVisible({ timeout: 10_000 });
        await categoryRow(panel, "CDL").click();
        const drawer = drawerFor(roPage, "CDL");
        await expect(drawer).toBeVisible();
        await expect(drawer.getByText("Read-only", { exact: true })).toBeVisible();
        await expect(drawer.getByRole("button", { name: "Save version" })).toHaveCount(0);
        await expect(drawer.getByRole("button", { name: "Archive category" })).toHaveCount(0);
      } finally {
        await roContext.close();
        await db().session.deleteMany({ where: { userId: readonlyUser.id } });
        await db().userOrganization.deleteMany({ where: { userId: readonlyUser.id } });
        await db().user.deleteMany({ where: { id: readonlyUser.id } });
      }
    });
  });
});
