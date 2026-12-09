import { expect, test } from "@playwright/test";
import { PICKUP_SIGNATURE_NAME } from "./tma-ui-api";
import {
  expectTokenSizedTouchTargets,
  openWithLateTelegram,
} from "./tma-ui-page";

test("pickup submits the authoritative consignor name plus both required PNG signatures", async ({
  page,
}) => {
  const recorder = await openWithLateTelegram(page, {
    inspectionPhase: "Pickup",
  });

  await page
    .getByRole("button", { name: "Open load BC-4001" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Load BC-4001" })
  ).toBeVisible();

  const inspectionSection = page
    .getByRole("heading", { name: "Inspection", exact: true })
    .locator("xpath=..");
  await inspectionSection
    .getByRole("button", { name: "Start", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Pickup Inspection" })
  ).toBeVisible();

  const signSection = page
    .getByRole("heading", { name: "Sign & complete" })
    .locator("xpath=..");
  await signSection
    .getByLabel("Consignor name", { exact: true })
    .fill(PICKUP_SIGNATURE_NAME);

  const consignorPad = signSection
    .getByText("Consignor signature", { exact: true })
    .locator("xpath=..");
  await consignorPad
    .getByText("Use typed signature instead", { exact: true })
    .click();
  await expect(
    consignorPad.getByLabel("Typed signature", { exact: true })
  ).toHaveValue(PICKUP_SIGNATURE_NAME);
  await consignorPad
    .getByRole("button", { name: "Apply typed signature" })
    .click();

  const driverPad = signSection
    .getByText(/^Driver signature/)
    .locator("xpath=..");
  await driverPad
    .getByText("Use typed signature instead", { exact: true })
    .click();
  await expect(
    driverPad.getByLabel("Typed signature", { exact: true })
  ).toHaveValue("Alex Rivera");
  await driverPad
    .getByRole("button", { name: "Apply typed signature" })
    .click();

  await expectTokenSizedTouchTargets(page, "pickup signature screen");
  const submit = signSection.getByRole("button", {
    name: "Sign pickup inspection",
  });
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect.poll(() => recorder.signRequests.length).toBe(1);
  expect(recorder.signRequests[0]).toEqual({
    driverSignatureBytes: expect.any(Number),
    driverSignatureType: "image/png",
    partyName: PICKUP_SIGNATURE_NAME,
    partySignatureBytes: expect.any(Number),
    partySignatureType: "image/png",
    phase: "Pickup",
    token: "inspection-token",
  });
  expect(recorder.signRequests[0].driverSignatureBytes).toBeGreaterThan(0);
  expect(recorder.signRequests[0].partySignatureBytes).toBeGreaterThan(0);
  await expect(
    page.getByRole("heading", { name: "Inspection complete ✓" })
  ).toBeVisible();
});
