/**
 * Driver retire flow E2E — pins the smoke-found dead end: the delete-refusal 409
 * says "Set them Inactive instead", so an Inactive control must exist and
 * actually retire the driver. Phase D2 folded this into the PROFILE (the Table
 * tab is gone):
 *   1. Status is editable in the profile edit mode and persists (badge flip).
 *   2. A retired driver disappears from NEW-work assignment pickers
 *      (dispatch DriverAssign) while the picker itself keeps working.
 *   3. Delete of a no-history driver still works (retire ≠ delete).
 *
 * Self-contained: creates its own driver via the rail's Add form, never mutates
 * seeded fixtures ("Test Driver" assignment on the Zenith load is only READ, and
 * the Acme load that dashboard.spec reassigns is avoided) — order-independent.
 */
import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { clickAntDialogButton } from "./helpers/open-ant-dialog";

const RETIRE_DRIVER = "E2E Retire Driver";

function railButton(page: Page, name: string) {
  return page
    .getByRole("list", { name: "Driver list" })
    .getByRole("button", { name: new RegExp(name) });
}

/** Ant Select keeps hidden accessibility/measurement nodes in the DOM. Scope
 * option clicks to the currently visible popup so a leave-motion copy cannot
 * win Playwright's role lookup and then disappear before the click lands. */
function visibleAntOption(page: Page, name: string) {
  return page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: new RegExp(`^${name}$`) });
}

/** Create a fresh (Active) driver via the rail's Add form; it auto-selects. */
async function createDriver(page: Page, name: string) {
  await page.goto("/drivers");
  // Rail header toggle opens the inline Add form.
  await page.getByRole("button", { name: "Add driver", exact: true }).click();
  await page.getByLabel("Name").fill(name);
  // Margin defaults to the type's company-keep %, so the submit is live. The
  // submit button is "Create driver" (distinct from the header toggle).
  await page.getByRole("button", { name: "Create driver" }).click();
  // On create the new driver auto-selects; its profile card appears.
  await expect(page.getByTestId("driver-profile")).toBeVisible({
    timeout: 10_000,
  });
  await expect(railButton(page, name)).toBeVisible({ timeout: 10_000 });
}

test.describe("Driver retire flow", () => {
  test("set Inactive → excluded from assignment picker → delete still allowed", async ({
    page,
  }) => {
    // A failed attempt can leave its retired row behind. Each invocation owns
    // a distinct name, so a diagnostic retry still tests its newly created row.
    const retireDriver = `${RETIRE_DRIVER} ${randomUUID()}`;
    await createDriver(page, retireDriver);
    const card = page.getByTestId("driver-profile");
    // Fresh driver defaults Active (identity-header badge).
    await expect(card.getByText("Active", { exact: true })).toBeVisible();

    // Retire: profile edit → status Select → Inactive → save. The trigger is a
    // combobox named by its aria-label ("Driver status"); options render in a
    // portal as role="option" — drive it via click + click.
    await card.getByRole("button", { name: "Edit", exact: true }).click();
    await card.getByRole("combobox", { name: "Driver status" }).click();
    await visibleAntOption(page, "Inactive").click();
    await card.getByRole("button", { name: "Save profile" }).click();
    // Wait for edit mode to EXIT (the Edit button returns) — this proves the PUT
    // resolved (onSuccess sets isEditing=false). Asserting the "Inactive" text
    // alone would false-pass on the still-open Select trigger's value BEFORE the
    // async save lands, and the next navigation would abort the in-flight PUT.
    await expect(card.getByRole("button", { name: "Edit", exact: true })).toBeVisible({
      timeout: 10_000,
    });
    // Read-back identity badge (not the Select) shows the retired status.
    await expect(card.getByText("Inactive", { exact: true })).toBeVisible();

    // Assignment exclusion: open the Zenith load's drawer, open DriverAssign,
    // search the retired name — it must NOT be offered. Positive control first:
    // an Active driver IS offered, proving the picker works and the negative
    // assertion can't pass vacuously.
    await page.goto("/dispatch?mode=table");
    const zenith = page.locator("tbody tr").filter({ hasText: "Zenith Hauling" });
    await expect(zenith).toHaveCount(1, { timeout: 30_000 });
    await zenith.getByRole("button", { name: "Open load L-1003 for Zenith Hauling", exact: true }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible({ timeout: 8_000 });
    await drawer.getByRole("button", { name: /Test Driver/ }).click();
    const picker = page.getByRole("dialog", { name: "Find a driver" });
    await expect(picker).toBeVisible();
    const search = picker.getByRole("combobox", { name: "Find a driver" });
    await expect(search).toBeVisible();
    // The picker can be opened before the Drawer's 300ms enter motion ends.
    // Once the transition callback fires it must preserve the user's newer
    // focus, not steal it back to the drawer body and dismiss the popover.
    await expect(page.locator(".ant-drawer-content-wrapper")).toHaveCSS(
      "transform",
      "none"
    );
    await expect(search).toBeVisible();
    await expect(search).toBeFocused();
    // "· <type>" suffix = the popover OPTION text — disambiguates from the
    // table's inline assign chips (dashboard.spec leaves one saying the same
    // name on the Acme row). The picker is now a Command listbox (kit
    // Popover+Command), so rows expose as role="option", not button.
    await search.fill("Owner Op");
    await expect(page.getByRole("option", { name: /Owner Op Driver · / })).toBeVisible();
    await search.fill(retireDriver);
    await expect(page.getByRole("option", { name: new RegExp(retireDriver) })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: /Test Driver/ })).toBeFocused();

    // Retire ≠ delete: a no-history driver may still be deleted outright, via
    // the profile kebab. The retired driver is hidden by the rail's default
    // "Active only" filter, so switch to "All drivers" to reach it.
    await page.goto("/drivers");
    await page
      .getByRole("combobox", { name: "Filter drivers by status" })
      .click();
    await visibleAntOption(page, "All drivers").click();
    await railButton(page, retireDriver).click();
    const card2 = page.getByTestId("driver-profile");
    await expect(card2).toBeVisible({ timeout: 10_000 });
    await card2.getByRole("button", { name: "Driver actions" }).click();
    await page.getByRole("menuitem", { name: "Delete driver" }).click();
    const [deleted] = await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/drivers" &&
        response.request().method() === "DELETE"
      ),
      clickAntDialogButton(page.getByRole("alertdialog"), "Delete driver"),
    ]);
    expect(deleted.status()).toBe(200);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(railButton(page, retireDriver)).toHaveCount(0, {
      timeout: 10_000,
    });
  });
});
