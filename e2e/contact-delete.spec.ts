/**
 * Contact Book delete flow E2E — pins the fix for the owner-reported dead end:
 * a contact could be created but NEVER deleted (no DELETE route, no UI control).
 *
 * Flow: add a contact through the UI (Add New Contact → Company name → Add
 * contact), then delete it via the new destructive control in the detail pane.
 * The delete goes through useConfirm's AlertDialog (role="alertdialog"); the
 * confirm button is found by its accessible name ("Delete contact").
 *
 * Self-contained: a unique company name (timestamped) so it never collides with
 * or mutates seeded fixtures, and it removes exactly what it created.
 */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { test, expect } from "@playwright/test";

const CONTACT = `E2E Delete Broker ${Date.now()}`;

test.describe("Contact Book delete flow", () => {
  test("create a contact → delete it via the detail-pane control → it leaves the list", async ({ page }) => {
    // Hydration gate: clicking "Add New Contact" before React attaches its
    // handler is a silent no-op (seen in full-suite runs where the server is
    // busier). The client's own GET /api/customers completing proves the
    // component mounted (the fetch fires from a client effect) — hydration is
    // done and the click below can't race. Data-independent: the e2e tenant
    // seeds NO Customer rows (seed.ts creates loads with customerName strings
    // only), so gating on list CONTENT would never resolve.
    const customersLoaded = page.waitForResponse(
      (r) => r.url().includes("/api/customers") && r.request().method() === "GET",
      { timeout: 15_000 }
    );
    await page.goto("/customers");
    await customersLoaded;

    await page.getByRole("button", { name: "Add contact", exact: true }).click();
    await page.getByLabel("Company name").fill(CONTACT);
    await page.getByRole("button", { name: "Add contact", exact: true }).last().click();

    // It shows up in the left list (the list button carries the name).
    const listItem = page.getByRole("button", { name: new RegExp(CONTACT) });
    await expect(listItem).toBeVisible({ timeout: 10_000 });

    // Select it (in case save didn't leave it selected) and delete.
    await listItem.click();
    await page.getByRole("button", { name: "Delete contact" }).click();

    // useConfirm AlertDialog — confirm by the action button's accessible name.
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: 8_000 });
    await clickAntDialogButton(dialog, "Delete contact");

    // Gone from the list.
    await expect(page.getByRole("button", { name: new RegExp(CONTACT) })).toHaveCount(0, { timeout: 10_000 });
  });
});
