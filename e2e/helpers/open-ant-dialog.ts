import { expect, type Locator } from "@playwright/test";

export async function expectOpenAntDialog(dialog: Locator) {
  await expect(dialog).toBeVisible();
  // Ant's appear-start phase can hold the same bounds for two frames before
  // its opening animation moves the target. A visible/stable input can still
  // be clicked at the old coordinates; wait for the actual motion to finish.
  await expect(dialog).not.toHaveClass(/(?:^|\s)ant-zoom-(?:appear|enter)(?:-\S+)?(?:\s|$)/);
}

export async function clickAntDialogButton(dialog: Locator, name: string) {
  await expectOpenAntDialog(dialog);
  await dialog.getByRole("button", { name, exact: true }).click();
}
