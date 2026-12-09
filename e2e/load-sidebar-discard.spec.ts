/**
 * Repro + regression for the owner-reported bug (2026-07-19): the dirty-close
 * guard's "Discard this load?" dialog — Cancel must dismiss the dialog and KEEP
 * the sidebar (with the operator's unsaved form) open; Discard must close both.
 * The dialog is the useConfirm AlertDialog stacked ABOVE the ingestion Sheet
 * (z-[150] over z-[101]) — this spec fails if the stacking or the settle wiring
 * ever regresses into an unclickable/looping Cancel.
 */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { test, expect } from "@playwright/test";

test.describe("New Load sidebar — dirty-close discard guard", () => {
  test("Cancel keeps the sidebar and the typed form; Discard closes it", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "New Load" }).click();
    const sidebar = page.getByRole("dialog", { name: "New load" });
    await expect(sidebar).toBeVisible();
    // The unified capture surface → manual entry mounts the review form.
    await sidebar
      .getByRole("button", { name: "Enter manually", exact: true })
      .click();

    // Dirty the form with a real keystroke (RHF isDirty flips on user input).
    const origin = page.getByPlaceholder("Origin (City, ST)");
    await origin.fill("Chicago, IL");

    // Ask the sheet to close via Escape — the guard must intercept.
    await page.keyboard.press("Escape");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Discard this load?");

    // CANCEL: dialog goes away, sidebar + typed value survive.
    await clickAntDialogButton(dialog, "Cancel");
    await expect(dialog).not.toBeVisible();
    await expect(origin).toBeVisible();
    await expect(origin).toHaveValue("Chicago, IL");

    // Escape again → dialog again → DISCARD closes the sidebar for real.
    await page.keyboard.press("Escape");
    const dialog2 = page.getByRole("alertdialog");
    await expect(dialog2).toBeVisible();
    await clickAntDialogButton(dialog2, "Discard");
    await expect(dialog2).not.toBeVisible();
    await expect(origin).not.toBeVisible();
  });
});
