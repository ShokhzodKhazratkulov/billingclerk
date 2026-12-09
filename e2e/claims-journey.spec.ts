/**
 * Claims journey (Wave B tree 1 self-smoke, spec §11 commit 7): a real
 * browser, real routes, real Postgres. Seed a signed inspection with two
 * Pickup marks + one Delivery mark → /claims → "New claim" → pick the load
 * and VIN → CLM-YYYYMM-0001 appears → open it → Evidence shows BOTH origin
 * marks and the delivery mark → link the delivery mark → add a $1,500 Repair
 * cost and a $500 Recovery → net $1,000 → Submit → Approve at $1,200 → money
 * block shows $1,200 → download the packet (%PDF-, > 50 KB: a frame PNG is
 * inside) → PATCH /api/loads/inspections void → 409 inspection_cited_by_claim
 * → Void the claim with a reason → the void now succeeds.
 *
 * afterEach deletes claim rows by raw SQL BEFORE the seeded-fixture org
 * teardown: the claim FKs RESTRICT Load/Vehicle/LoadInspection, and
 * cleanupSession deletes Vehicle rows before the org cascade.
 */
import { expectOpenAntDialog } from "./helpers/open-ant-dialog";
import { test, expect, db, deleteLoadsWithMirrors } from "./fixtures";
import {
  seedSignedInspectionWithMarks,
  teardownClaimRows,
  teardownSeededInspection,
  selectKitOption,
  expectToast,
  type SeededClaimEvidence,
} from "./claims-helpers";

const RUN = `${Date.now().toString(36)}`;
let seededEvidence: SeededClaimEvidence | null = null;

test.describe("Claims journey", () => {
  test.afterEach(async ({ seeded }) => {
    await teardownClaimRows(db(), seeded.orgId);
    if (seededEvidence) {
      await teardownSeededInspection(db(), seededEvidence);
      await deleteLoadsWithMirrors([seededEvidence.loadId], seeded.orgId);
      seededEvidence = null;
    }
  });

  test("file → assess → cost → submit → approve → packet → void guard → void", async ({ isolatedContext, seeded }) => {
    const page = await isolatedContext.newPage();
    const driver = await db().driver.findFirstOrThrow({ where: { orgId: seeded.orgId, name: "Test Driver" } });
    const ev = await seedSignedInspectionWithMarks(db(), seeded.orgId, RUN, { driverId: driver.id });
    seededEvidence = ev;
    let claimId = "";
    let claimNumber = "";

    await test.step("1. /claims → New claim → load + VIN → CLM-YYYYMM-0001", async () => {
      await page.goto("/claims");
      await expect(page.getByRole("heading", { name: "Claims" })).toBeVisible({ timeout: 15_000 });
      await page.getByRole("button", { name: "New claim" }).click();
      const dialog = page.getByRole("dialog");
      await expectOpenAntDialog(dialog);
      await expect(dialog).toBeVisible();
      await selectKitOption(page, dialog.getByRole("combobox", { name: "Load" }), ev.loadNumber);
      await expect(dialog.getByTestId("claim-inspection-hint")).toContainText("pickup signed", { timeout: 10_000 });
      await dialog.getByLabel("Claimed amount (USD)").fill("1,500.00");
      await dialog.getByLabel("Description").fill("Scratch on the left front door at delivery");
      await dialog.getByRole("button", { name: "File claim" }).click();
      await expectToast(page, /CLM-\d{6}-0001 filed/);
      const row = await db().claim.findFirstOrThrow({ where: { orgId: seeded.orgId } });
      claimId = row.id;
      claimNumber = row.claimNumber;
      expect(claimNumber).toMatch(/^CLM-\d{6}-0001$/);
      expect(row.vehicleId).toBe(ev.vehicleId); // copied FROM the inspection
      expect(row.inspectionId).toBe(ev.inspectionId);
      expect(row.claimedAmountCents).toBe(150000);
      expect(row.approvedAmountCents).toBeNull();
      await expect(page.getByRole("link", { name: claimNumber })).toBeVisible({ timeout: 10_000 });
    });

    await test.step("2. open → Evidence shows BOTH origin marks (dimmed) and the delivery mark; link the delivery mark", async () => {
      await page.getByRole("link", { name: claimNumber }).click();
      await expect(page.getByTestId("claim-detail")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("claim-adjudicated")).toHaveText("Not adjudicated");
      const evidence = page.getByTestId("claim-evidence");
      await expect(evidence.getByTestId("claim-mark-Pickup-1")).toBeVisible({ timeout: 10_000 });
      await expect(evidence.getByTestId("claim-mark-Pickup-2")).toBeVisible();
      await expect(evidence.getByTestId("claim-mark-Delivery-1")).toBeVisible();
      // Both phases' markers are drawn on the frame: 2 pickup circles + 1 delivery square.
      await expect(evidence.locator('g[aria-label^="Pickup damage marker"]')).toHaveCount(2);
      await expect(evidence.locator('g[aria-label^="Delivery damage marker"]')).toHaveCount(1);
      await evidence.getByTestId("claim-mark-Delivery-1").click();
      await evidence.getByRole("button", { name: /Link 1 selected/ }).click();
      await expectToast(page, "1 mark linked");
      await expect(evidence.getByTestId("claim-linked-mark")).toHaveCount(1, { timeout: 10_000 });
      await expect(evidence.getByTestId("claim-linked-mark")).toContainText("MD — Major Damage · Delivery");
      const link = await db().claimDamageLink.findFirstOrThrow({ where: { orgId: seeded.orgId, claimId } });
      expect(link).toMatchObject({ damageId: ev.deliveryMarkId, phase: "Delivery", damageCodeSnapshot: "MD", vehicleId: ev.vehicleId });
    });

    await test.step("3. Cost $1,500 Repair + Recovery $500 → net $1,000", async () => {
      const costs = page.getByTestId("claim-costs");
      await costs.getByLabel("Amount (USD)").fill("1500.00");
      await costs.getByLabel("Description").fill("Repaint left front door");
      await costs.getByRole("button", { name: "Add cost" }).click();
      await expectToast(page, "Cost recorded");
      await expect(costs.getByTestId("claim-net-cost")).toHaveText("$1,500.00", { timeout: 10_000 });
      await selectKitOption(page, costs.getByRole("combobox", { name: "Cost direction" }), "Recovery");
      await costs.getByLabel("Amount (USD)").fill("500");
      await costs.getByLabel("Description").fill("Insurer payment");
      await costs.getByRole("button", { name: "Add cost" }).click();
      await expect(costs.getByTestId("claim-net-cost")).toHaveText("$1,000.00", { timeout: 10_000 });
      const rows = await db().claimCost.findMany({ where: { orgId: seeded.orgId, claimId }, orderBy: { createdAt: "asc" } });
      expect(rows.map((r) => [r.direction, r.amountCents])).toEqual([["Cost", 150000], ["Recovery", 50000]]);
    });

    await test.step("4. Submit → Approve at $1,200 (owner session) → money block shows $1,200.00", async () => {
      await page.getByRole("button", { name: "Submit", exact: true }).click();
      await expectToast(page, `${claimNumber} submitted`);
      await page.getByRole("button", { name: "Approve", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expectOpenAntDialog(dialog);
      await dialog.getByLabel("Approved amount (USD)").fill("1,200.00");
      await dialog.getByRole("button", { name: "Approve", exact: true }).click();
      await expectToast(page, `${claimNumber} approved`);
      await expect(page.getByTestId("claim-adjudicated")).toHaveText("$1,200.00", { timeout: 10_000 });
      const row = await db().claim.findUniqueOrThrow({ where: { id: claimId } });
      expect(row).toMatchObject({ status: "Approved", approvedAmountCents: 120000 });
      expect(row.adjudicatedAt).not.toBeNull();
      const audit = await db().auditLog.findMany({ where: { orgId: seeded.orgId, entityId: claimId, action: "claim.approved" } });
      expect(audit).toHaveLength(1);
    });

    await test.step("5. Packet download → %PDF- and > 50 KB (a frame PNG is inside)", async () => {
      const res = await page.request.get(`/api/claims/${claimId}/packet`);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toBe("application/pdf");
      expect(res.headers()["content-disposition"]).toBe(`attachment; filename="${claimNumber}.pdf"`);
      const body = await res.body();
      expect(body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(body.length).toBeGreaterThan(50 * 1024);
    });

    await test.step("6. void the inspection → 409 inspection_cited_by_claim; void the claim → the void now succeeds", async () => {
      const refused = await page.request.patch("/api/loads/inspections", { data: { id: ev.inspectionId, action: "void", voidReason: "redo" } });
      expect(refused.status()).toBe(409);
      expect(await refused.json()).toMatchObject({ error: "inspection_cited_by_claim" });
      expect((await db().loadInspection.findUniqueOrThrow({ where: { id: ev.inspectionId } })).status).toBe("Completed");

      await page.getByRole("button", { name: "Void", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expectOpenAntDialog(dialog);
      await dialog.getByLabel("Reason").fill("Filed against the wrong VIN");
      await dialog.getByRole("button", { name: "Void claim" }).click();
      await expectToast(page, `${claimNumber} voided`);
      const row = await db().claim.findUniqueOrThrow({ where: { id: claimId } });
      expect(row.status).toBe("Voided");
      expect(row.voidedAt).not.toBeNull();

      const allowed = await page.request.patch("/api/loads/inspections", { data: { id: ev.inspectionId, action: "void", voidReason: "redo" } });
      expect(allowed.status()).toBe(200);
      expect((await db().loadInspection.findUniqueOrThrow({ where: { id: ev.inspectionId } })).status).toBe("Voided");
    });
  });
});
