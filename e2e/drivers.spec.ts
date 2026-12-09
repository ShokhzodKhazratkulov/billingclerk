/**
 * Drivers roster E2E — guards the Phase-D2 fold-in: the Table tab is GONE, rail
 * + profile IS the section. The #84 margin guard and the delete-with-history
 * 409 message now live in the PROFILE edit mode; this spec pins them there at
 * equal strength.
 *
 * Bug classes covered:
 *   1. #84 margin guard — an unparseable margin parses to null (parseMarginPercent),
 *      so the field goes aria-invalid AND Save is disabled: a bad value can never
 *      fabricate a wrong company cut that feeds settlement math. The margin input
 *      is type=number (the browser blocks alpha keystrokes), so the reachable
 *      null cases are a CLEARED field ("" → null, the "typo salvaged nothing"
 *      state the guard's own comment calls out) and OUT-OF-RANGE (150, which the
 *      strict parser rejects rather than clamps — mirroring the server zod).
 *   2. Margin persistence — a valid margin round-trips through the shared
 *      ['drivers'] cache + DB (visible after reload).
 *   3. Delete of a driver WITH history must NOT delete (FK RESTRICT → 409) and
 *      must SAY so (error toast naming the retire alternative).
 *
 * Runs authenticated via the seeded storageState (global-setup). Seeded
 * fixtures: "Test Driver" carries 3 loads (delete must refuse) and margin 10.
 */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { test, expect, type Page } from "@playwright/test";

const SEEDED_DRIVER = "Test Driver";

function railButton(page: Page, name: string) {
  return page
    .getByRole("list", { name: "Driver list" })
    .getByRole("button", { name: new RegExp(name) });
}

/** Open the seeded driver's profile and enter edit mode. */
async function openProfileEdit(page: Page) {
  await page.goto("/drivers");
  await railButton(page, SEEDED_DRIVER).click();
  const card = page.getByTestId("driver-profile");
  await expect(card).toBeVisible({ timeout: 10_000 });
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  return card;
}

test.describe("Drivers roster", () => {
  test("#84 bad margin → field aria-invalid + Save disabled (never fabricates a cut)", async ({
    page,
  }) => {
    const card = await openProfileEdit(page);
    const margin = card.getByRole("spinbutton", { name: "Driver pay percent" });
    await expect(margin).toBeVisible();
    const save = card.getByRole("button", { name: "Save profile" });

    // Cleared field → parseMarginPercent("") === null. The type=number input
    // blocks alpha keystrokes, so a cleared field is the reachable "a typo
    // salvaged nothing" state; it must flag + block, never fabricate a 0.
    await margin.clear();
    await expect(margin).toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeDisabled();

    // Out of range also rejects (mirrors the server zod .min(0).max(100) — the
    // strict parser rejects rather than clamps).
    await margin.fill("150");
    await expect(margin).toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeDisabled();

    // A valid value clears both.
    await margin.fill("10");
    await expect(margin).not.toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeEnabled();
  });

  test("valid margin edit persists through the shared cache + DB", async ({
    page,
  }) => {
    const card = await openProfileEdit(page);
    const margin = card.getByRole("spinbutton", { name: "Driver pay percent" });

    // The input is the DRIVER-PAY % (UI edge); storage stays company cut.
    // 90 → 85 (driver keeps 85% → company keeps 15). Then restore to 90 so the
    // seed (marginPercent 10 = driver keeps 90) is idempotent across reruns.
    await margin.fill("85");
    await card.getByRole("button", { name: "Save profile" }).click();
    // Read-back: the display-only "Keeps N%" chip echoes the driver-pay value.
    await expect(card.getByText("Keeps 85%")).toBeVisible({ timeout: 10_000 });

    // Reload — the value survives (DB round-trip, not local state).
    await page.reload();
    await railButton(page, SEEDED_DRIVER).click();
    await expect(
      page.getByTestId("driver-profile").getByText("Keeps 85%")
    ).toBeVisible({ timeout: 10_000 });

    // Restore to the seeded value (driver keeps 90 → stored company cut 10).
    const card2 = page.getByTestId("driver-profile");
    await card2.getByRole("button", { name: "Edit", exact: true }).click();
    await card2.getByRole("spinbutton", { name: "Driver pay percent" }).fill("90");
    await card2.getByRole("button", { name: "Save profile" }).click();
    await expect(card2.getByText("Keeps 90%")).toBeVisible({ timeout: 10_000 });
  });

  test("deleting a driver with load history refuses with a visible 409 message", async ({
    page,
  }) => {
    await page.goto("/drivers");
    await railButton(page, SEEDED_DRIVER).click();
    const card = page.getByTestId("driver-profile");
    await expect(card).toBeVisible({ timeout: 10_000 });

    // Delete via the profile kebab → confirm.
    await card.getByRole("button", { name: "Driver actions" }).click();
    await page.getByRole("menuitem", { name: "Delete driver" }).click();
    const confirmation = page.getByRole("alertdialog", {
      name: "Delete driver?",
    });
    await expect(confirmation).toBeVisible();
    const consequence = confirmation.getByText(
      /Only drivers with no load or settlement history/
    );
    await expect(consequence).toHaveAttribute("id", /confirm-description/);
    const consequenceId = await consequence.getAttribute("id");
    expect(consequenceId).not.toBeNull();
    await expect(confirmation).toHaveAttribute(
      "aria-describedby",
      consequenceId!
    );
    await expect(
      confirmation.getByRole("button", { name: "Cancel" })
    ).toBeFocused();
    await clickAntDialogButton(confirmation, "Delete driver");

    // The FK RESTRICT 409 must surface as a toast — not vanish silently.
    await expect(page.getByText(/load or settlement history/)).toBeVisible({
      timeout: 10_000,
    });
    // And the driver must still be in the rail.
    await expect(railButton(page, SEEDED_DRIVER)).toBeVisible();
  });
});
