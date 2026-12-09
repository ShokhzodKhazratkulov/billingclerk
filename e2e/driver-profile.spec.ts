/**
 * Driver profile (Phase D) E2E — the ship.cars-pattern rail + detail view that
 * became the DEFAULT /drivers surface. Guards:
 *   1. Rail renders the seeded drivers; selecting one shows its profile card.
 *   2. Profile edit (address + notes) PERSISTS across a reload — proves
 *      the PUT round-tripped through the shared ['drivers'] cache + DB.
 *   3. A compliance document version with a PAST expiresOn shows the
 *      "Expired" badge on its DocumentSlotsTable row (Wave A tree 1, PR #430
 *      — rewritten against the compliance document spine; the old
 *      "Add document" form + DriverDocument table this used to drive were
 *      retired the same PR that shipped e2e/compliance-journey.spec.ts
 *      (which covers the rest of that journey on an isolated tenant); the
 *      DriverDocument table itself follows the release-1/2 contract: client
 *      stopped selecting it in release 1 (PR #435), dropped in release 2,
 *      migration 20260829160000).
 *   4. The activity feed identifies the seeded pickups as scheduled; no
 *      confirmed movement exists for these three loads.
 *
 * The #84 margin guard + #87 retire flow moved INTO this profile (the Table tab
 * was retired in Phase D2) and are pinned by drivers.spec / driver-retire.spec.
 *
 * Runs authenticated via the seeded storageState (global-setup). Reads the
 * seeded "Test Driver"; edits are its own (idempotent set values), so the spec
 * is order-independent with the other driver specs. Test 3 is the one
 * exception that writes a REAL compliance row against this SHARED tenant's
 * driver (not an isolated org like compliance-journey.spec.ts) and cleans it
 * up in a `finally`, same posture as test 2's scratch driver.
 */
import { test, expect, type Page } from "@playwright/test";
import { db } from "./fixtures";
import { docsRegion, categoryRow, drawerFor, closeDrawer, setKitDate, dayStringOffset } from "./compliance-helpers";

const SEEDED_DRIVER = "Test Driver";
const PROFILE_EDIT_DRIVER = `E2E Profile Driver ${Date.now()}`;

function railButton(page: Page, name: string) {
  return page
    .getByRole("list", { name: "Driver list" })
    .getByRole("button", { name: new RegExp(name) });
}

test.describe("Driver profile", () => {
  test("rail → select → profile card renders", async ({ page }) => {
    await page.goto("/drivers");
    // Profiles is the default tab: the rail is present without a tab switch.
    await expect(railButton(page, SEEDED_DRIVER)).toBeVisible({ timeout: 10_000 });
    await railButton(page, SEEDED_DRIVER).click();

    const card = page.getByTestId("driver-profile");
    await expect(card).toBeVisible({ timeout: 10_000 });
    // Identity header shows the name and the display-only "Keeps N%" chip
    // (Test Driver's margin is 10 → keeps 90%).
    await expect(card.getByRole("heading", { name: SEEDED_DRIVER })).toBeVisible();
    await expect(card.getByText("Keeps 90%")).toBeVisible();
  });

  test("edit address + notes persists after reload", async ({ page }) => {
    const seededOrgId = process.env.E2E_SEEDED_ORG_ID;
    expect(seededOrgId, "global-setup must expose the seeded org id").toBeTruthy();
    const driver = await db().driver.create({
      data: {
        orgId: seededOrgId!,
        name: PROFILE_EDIT_DRIVER,
        marginPercent: 10,
        type: "Company Driver",
      },
    });

    try {
      await page.goto("/drivers");
      await railButton(page, PROFILE_EDIT_DRIVER).click();
      const card = page.getByTestId("driver-profile");
      await expect(card).toBeVisible({ timeout: 10_000 });

      await card.getByRole("button", { name: "Edit", exact: true }).click();

      const ADDR = "123 Test Depot Rd";
      const NOTES = "E2E profile persistence note";
      await card.getByLabel("Address").fill(ADDR);
      // Equipment is canonical through the linked truck/trailer records. Exercise
      // a real driver-profile field here instead of the retired freeform trailer
      // type, which operators must not be able to edit independently.
      await card.getByLabel("Notes").fill(NOTES);

      await card.getByRole("button", { name: "Save profile" }).click();
      // Read-back mode shows the saved values.
      await expect(card.getByText(ADDR)).toBeVisible({ timeout: 10_000 });
      await expect(card.getByText(NOTES)).toBeVisible();

      // Reload and re-select — the values survive (DB round-trip, not local state).
      await page.reload();
      await railButton(page, PROFILE_EDIT_DRIVER).click();
      await expect(page.getByTestId("driver-profile").getByText(ADDR)).toBeVisible({
        timeout: 10_000,
      });
      await expect(
        page.getByTestId("driver-profile").getByText(NOTES)
      ).toBeVisible();
    } finally {
      await db().driver.deleteMany({
        where: { id: driver.id, orgId: seededOrgId! },
      });
    }
  });

  test("compliance document with a PAST expiresOn shows the Expired badge", async ({ page }) => {
    const seededOrgId = process.env.E2E_SEEDED_ORG_ID;
    expect(seededOrgId, "global-setup must expose the seeded org id").toBeTruthy();
    const driver = await db().driver.findFirstOrThrow({
      where: { orgId: seededOrgId!, name: SEEDED_DRIVER },
    });

    try {
      await page.goto("/drivers");
      await railButton(page, SEEDED_DRIVER).click();
      const card = page.getByTestId("driver-profile");
      await expect(card).toBeVisible({ timeout: 10_000 });

      const docs = docsRegion(page);
      await expect(docs.getByText("Medical card", { exact: true })).toBeVisible({ timeout: 10_000 });
      await categoryRow(docs, "Medical card").click();
      const drawer = drawerFor(page, "Medical card");
      await expect(drawer).toBeVisible();

      // Any clearly-past day works; -15d keeps it well clear of "expiring
      // soon" on the other side of the boundary.
      const pastDay = dayStringOffset(-15);
      await setKitDate(page, drawer.getByRole("textbox", { name: "Expiration date" }), pastDay);
      await drawer.getByRole("button", { name: "Save version" }).click();
      await expect(page.getByRole("status").getByText("Recorded", { exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await closeDrawer(page);

      // The expired tint surfaces as an "Expired" badge on the row.
      await expect(categoryRow(docs, "Medical card")).toContainText("Expired", { timeout: 10_000 });
    } finally {
      // Clean up so the spec is idempotent across reruns — this writes a REAL
      // row against the SHARED tenant's driver, not an isolated org, so
      // leaving it behind would leak "Medical card: Expired" into every other
      // shared-tenant spec/rerun that reads this driver's compliance state.
      // Raw SQL, not the Prisma model client: eslint's NO_DIRECT_COMPLIANCE_WRITE
      // selector bans complianceDoc[Version].{create,update,delete,...}
      // everywhere except the single writer (src/lib/compliance/write.ts) —
      // this is test-only teardown, the same escape hatch
      // compliance-journey.spec.ts's afterEach uses.
      await db().$executeRaw`DELETE FROM "ComplianceDocVersion" WHERE "orgId" = ${seededOrgId} AND "docId" IN (SELECT id FROM "ComplianceDoc" WHERE "orgId" = ${seededOrgId} AND "driverId" = ${driver.id} AND category = 'MedicalCard')`;
      await db().$executeRaw`DELETE FROM "ComplianceDoc" WHERE "orgId" = ${seededOrgId} AND "driverId" = ${driver.id} AND category = 'MedicalCard'`;
    }
  });

  test("activity feed labels unconfirmed seeded pickups as scheduled", async ({ page }) => {
    await page.goto("/drivers");
    await railButton(page, SEEDED_DRIVER).click();
    const card = page.getByTestId("driver-profile");
    await expect(card).toBeVisible({ timeout: 10_000 });

    // These loads have planned dates but no confirmed pickup/delivery evidence.
    // HS-027 forbids representing that plan as a completed movement.
    const activity = card.getByRole("heading", { name: "Activity" });
    await expect(activity).toBeVisible();
    for (const reference of ["L-1001", "L-1002", "L-1003"]) {
      await expect(card.getByText(new RegExp(`^Pickup scheduled load ${reference} from `))).toBeVisible();
    }
    await expect(card.getByText(/^(Picked up|Delivered) load /)).toHaveCount(0);
  });
});
