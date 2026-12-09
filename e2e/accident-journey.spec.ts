/**
 * SAF-6 user journey on the real browser/routes/PostgreSQL stack: create the
 * register entry, prove visible defaults and derived §382.303(b) state, seed one
 * cargo claim while explaining an uninspected VIN, adjudicate, export, prove
 * the live-claim archive guard, void the claim, then archive/restore visibility.
 */
import { clickAntDialogButton, expectOpenAntDialog } from "./helpers/open-ant-dialog";
import type { Locator, Page } from "@playwright/test";
import { test, expect, db, deleteLoadsWithMirrors } from "./fixtures";
import {
  expectToast,
  seedSignedInspectionWithDeliveryDamage,
  selectKitOption,
  teardownClaimRows,
  teardownSeededInspection,
  type SeededClaimEvidence,
} from "./claims-helpers";
import { setKitDate } from "./compliance-helpers";
import { deleteDocument, isStorageConfigured } from "../src/lib/storage";

const RUN = Date.now().toString(36);
const ACCIDENT_DAY = "2026-08-21"; // before the fixture's signed delivery
let evidence: SeededClaimEvidence | null = null;
let truckId: string | null = null;

function drawer(page: Page) {
  return page.locator(".ant-drawer-content-wrapper:visible").last();
}

function selectedOption(container: Locator, name: string | RegExp) {
  return container
    .getByRole("combobox", { name })
    .locator(
      "xpath=ancestor-or-self::*[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')][1]"
    )
    .locator(".ant-select-content");
}

test.describe("Accident register journey", () => {
  test.afterEach(async ({ seeded }) => {
    await teardownClaimRows(db(), seeded.orgId);
    await db().$executeRaw`DELETE FROM "Accident" WHERE "orgId" = ${seeded.orgId}`;
    const storedReports = await db().$queryRaw<Array<{ fileKey: string | null }>>`
      SELECT v."fileKey" FROM "ComplianceDocVersion" v
      JOIN "ComplianceDoc" d ON d.id = v."docId" AND d."orgId" = v."orgId"
      WHERE v."orgId" = ${seeded.orgId} AND d.category = 'AccidentReport'
    `;
    if (isStorageConfigured()) {
      for (const report of storedReports) {
        if (report.fileKey) await deleteDocument(report.fileKey);
      }
    }
    await db().$executeRaw`DELETE FROM "ComplianceDocVersion" WHERE "orgId" = ${seeded.orgId} AND "docId" IN (SELECT id FROM "ComplianceDoc" WHERE "orgId" = ${seeded.orgId} AND category = 'AccidentReport')`;
    await db().$executeRaw`DELETE FROM "ComplianceDoc" WHERE "orgId" = ${seeded.orgId} AND category = 'AccidentReport'`;
    await db().$executeRaw`DELETE FROM "AppConfig" WHERE key LIKE ${`accident_seq:%:${seeded.orgId}`}`;
    if (evidence) {
      await teardownSeededInspection(db(), evidence);
      await deleteLoadsWithMirrors([evidence.loadId], seeded.orgId);
      evidence = null;
    }
    if (truckId) {
      await db().truck.deleteMany({ where: { id: truckId, orgId: seeded.orgId } });
      truckId = null;
    }
  });

  test("record → derive → seed → adjudicate → export → guard → void → archive", async ({ isolatedContext, seeded }) => {
    test.setTimeout(120_000);
    const page = await isolatedContext.newPage();
    const driver = await db().driver.findFirstOrThrow({ where: { orgId: seeded.orgId, name: "Test Driver" } });
    const seededEvidence = await seedSignedInspectionWithDeliveryDamage(db(), seeded.orgId, RUN, { driverId: driver.id });
    evidence = seededEvidence;
    const secondVin = "1FTFW1E50JFA00001";
    await db().vehicle.create({
      data: {
        orgId: seeded.orgId,
        orderId: seededEvidence.orderId,
        assignedLoadId: seededEvidence.loadId,
        position: 2,
        rawVin: secondVin,
        normalizedVin: secondVin,
        vehicleInfo: "2018 Ford F-150",
        source: "manual",
      },
    });
    const truck = await db().truck.create({ data: { orgId: seeded.orgId, unitNumber: `ACC-${RUN}` } });
    truckId = truck.id;
    let accidentId = "";
    let accidentNumber = "";
    let claimId = "";
    let claimNumber = "";

    await test.step("1. sidebar and empty register", async () => {
      await page.goto("/safety/accidents");
      await expect(page.getByRole("heading", { name: "Accident register" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("link", { name: "Accidents" })).toBeVisible();
      await expect(page.getByText("No accidents in this register view")).toBeVisible({ timeout: 10_000 });
    });

    await test.step("2. required defaults are visible; qualified scope derives §382.303(b)", async () => {
      let createRequests = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          request.url().endsWith("/api/safety/accidents")
        ) {
          createRequests += 1;
        }
      });
      await page.getByRole("button", { name: "Record accident" }).click();
      const form = drawer(page);
      await expect(form.getByLabel("Injuries requiring treatment away from scene")).toHaveValue("0");
      await expect(form.getByLabel("Fatalities")).toHaveValue("0");
      await expect(form.getByRole("checkbox", { name: /disabling damage requiring transport away/i })).not.toBeChecked();
      await expect(form.getByRole("checkbox", { name: /Hazardous materials released/ })).not.toBeChecked();
      await expect(
        form.getByRole("checkbox", {
          name: /involved CMV driver received.*moving-traffic citation/i,
        })
      ).not.toBeChecked();
      await expect(selectedOption(form, "Driver condition")).toHaveText("No injuries");
      await expect(
        selectedOption(form, "CMV operated on a public road in commerce")
      ).toHaveText("Needs review");

      await setKitDate(page, form.getByRole("textbox", { name: "Date of accident" }), ACCIDENT_DAY);
      await form.getByLabel("City or nearest town").fill("Austin");
      await form.getByRole("textbox", { name: "State", exact: true }).fill("TX");
      await selectKitOption(page, form.getByRole("combobox", { name: "Driver", exact: true }), "Test Driver");
      await selectKitOption(page, form.getByRole("combobox", { name: "Truck", exact: true }), truck.unitNumber);
      await selectKitOption(page, form.getByRole("combobox", { name: "Load", exact: true }), seededEvidence.loadNumber);
      await expect(form.getByTestId("accident-cargo-preview")).toContainText(seededEvidence.vin);
      await expect(form.getByTestId("accident-cargo-preview")).toContainText(secondVin);
      await selectKitOption(page, form.getByRole("combobox", { name: "Driver condition" }), "Injured, hospitalized");
      await expect(form.getByLabel("Injuries requiring treatment away from scene")).toHaveValue("1");
      await selectKitOption(page, form.getByRole("combobox", { name: "CMV operated on a public road in commerce" }), "Yes");
      await selectKitOption(page, form.getByRole("combobox", { name: /subject to Part 382.*safety-sensitive/i }), "Yes");
      await selectKitOption(page, form.getByRole("combobox", { name: "Occurrence involved only an excluded activity" }), "No");
      await form
        .getByRole("checkbox", {
          name: /involved CMV driver received.*moving-traffic citation/i,
        })
        .click();
      const required = form.getByRole("checkbox", { name: /Controlled-substances test required/ });
      await expect(required).toBeChecked();
      await expect(required).toBeDisabled();
      expect(createRequests).toBe(0);

      const response = page.waitForResponse((candidate) => candidate.url().endsWith("/api/safety/accidents") && candidate.request().method() === "POST");
      await form.getByRole("button", { name: "Record accident" }).click();
      expect((await response).status()).toBe(201);
      expect(createRequests).toBe(1);
      const rows = await db().$queryRaw<Array<{ id: string; accidentNumber: string; injuries: number; drugTestRequired: boolean }>>`
        SELECT id, "accidentNumber", injuries, "drugTestRequired" FROM "Accident" WHERE "orgId" = ${seeded.orgId}
      `;
      expect(rows).toHaveLength(1);
      ({ id: accidentId, accidentNumber } = rows[0]);
      expect(accidentNumber).toMatch(/^ACC-2026-0001$/);
      expect(rows[0]).toMatchObject({ injuries: 1, drugTestRequired: true });
      await expect(drawer(page)).toContainText(accidentNumber, { timeout: 10_000 });
      await expect(drawer(page)).toContainText("DOT recordable");
    });

    await test.step("3. seed creates one claim and explains the uninspected VIN", async () => {
      const d = drawer(page);
      const response = page.waitForResponse((candidate) => candidate.url().includes(`/api/safety/accidents/${accidentId}/seed-claim`) && candidate.request().method() === "POST");
      await d.getByRole("button", { name: "Seed cargo claims" }).click();
      expect((await response).status()).toBe(200);
      const claims = await db().claim.findMany({ where: { orgId: seeded.orgId, accidentId } });
      expect(claims).toHaveLength(1);
      claimId = claims[0].id;
      claimNumber = claims[0].claimNumber;
      await expect(d.getByTestId("accident-seed-results")).toContainText(claimNumber, { timeout: 10_000 });
      await expect(d.getByTestId("accident-seed-results")).toContainText(secondVin);
      await expect(d.getByTestId("accident-seed-results")).toContainText("no-inspection");
    });

    await test.step("4. admin adjudicates and the register export carries ACC-", async () => {
      const d = drawer(page);
      await selectKitOption(page, d.getByRole("combobox", { name: "Preventability" }), "Preventable");
      const saved = page.waitForResponse((candidate) => candidate.url().endsWith(`/api/safety/accidents/${accidentId}`) && candidate.request().method() === "PATCH");
      await d.getByRole("button", { name: "Save accident" }).click();
      expect((await saved).status()).toBe(200);
      await expectToast(page, "Accident saved");
      await expect(d.getByText("Preventable", { exact: true }).first()).toBeVisible({ timeout: 10_000 });

      const csv = await page.request.get("/api/safety/accidents/export");
      expect(csv.status()).toBe(200);
      const body = await csv.text();
      expect(body.split("\n")[0]).toContain("Register #");
      expect(body).toContain(accidentNumber);

      const storageConfigured = isStorageConfigured();
      if (storageConfigured) {
        await d.getByLabel("Police report file").setInputFiles({
          name: "police-report.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\n% SAF-6 e2e police report\n"),
        });
        const attached = page.waitForResponse((candidate) => candidate.url().endsWith(`/api/safety/accidents/${accidentId}/police-report`) && candidate.request().method() === "POST");
        await d.getByRole("button", { name: "Attach report" }).click();
        expect((await attached).status()).toBe(200);
        await expect(d.getByRole("link", { name: "police-report.pdf" })).toBeVisible({ timeout: 10_000 });
      } else {
        test.info().annotations.push({
          type: "skip-reason",
          description: "Police-report upload skipped: R2 storage is not configured in this local run. Route multipart/compensation tests cover the no-storage branch.",
        });
      }
    });

    await test.step("5. a live claim blocks archive; voiding it unlocks archive", async () => {
      const d = drawer(page);
      await d.getByRole("button", { name: "Archive accident" }).click();
      const refused = page.waitForResponse((candidate) => candidate.url().endsWith(`/api/safety/accidents/${accidentId}`) && candidate.request().method() === "PATCH");
      await clickAntDialogButton(page.getByRole("alertdialog"), "Archive");
      expect((await refused).status()).toBe(409);
      await expect(d.getByRole("alert")).toContainText("accident-has-live-claims");
      const stillLive = await db().$queryRaw<Array<{ archivedAt: Date | null }>>`SELECT "archivedAt" FROM "Accident" WHERE id = ${accidentId}`;
      expect(stillLive[0].archivedAt).toBeNull();

      await page.goto(`/claims/${encodeURIComponent(claimId)}`);
      await expect(page.getByTestId("claim-detail")).toBeVisible({ timeout: 15_000 });
      await page.getByRole("button", { name: "Void", exact: true }).click();
      await expectOpenAntDialog(page.getByRole("dialog"));
      await page.getByRole("dialog").getByLabel("Reason").fill("E2E archive prerequisite");
      await page.getByRole("dialog").getByRole("button", { name: "Void claim" }).click();
      await expectToast(page, `${claimNumber} voided`);

      await page.goto(`/safety/accidents?accident=${encodeURIComponent(accidentId)}`);
      const reopened = drawer(page);
      await expect(reopened).toContainText(accidentNumber, { timeout: 15_000 });
      await reopened.getByRole("button", { name: "Archive accident" }).click();
      const accepted = page.waitForResponse((candidate) => candidate.url().endsWith(`/api/safety/accidents/${accidentId}`) && candidate.request().method() === "PATCH");
      await clickAntDialogButton(page.getByRole("alertdialog"), "Archive");
      expect((await accepted).status()).toBe(200);
      await expect(
        reopened.getByText(/^Archived \d{1,2}\/\d{1,2}\/\d{4}$/)
      ).toBeVisible({ timeout: 10_000 });
      await page.locator(".ant-drawer-close:visible").first().click();
      await expect(page.getByText("No accidents in this register view")).toBeVisible({ timeout: 10_000 });
      await page.getByRole("checkbox", { name: "Include archived" }).click();
      await expect(page.getByText(accidentNumber, { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(page.locator("tr", { hasText: accidentNumber })).toHaveClass(/line-through/);
    });
  });
});
