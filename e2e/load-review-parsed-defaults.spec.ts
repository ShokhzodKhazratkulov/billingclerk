/**
 * Regression for D-2026-0814-29: RHF's native register callback initially
 * wrote parsed defaults into Ant inputs, then Ant's field-array rerender
 * replaced them with empty internal state. The upload response was correct,
 * but the review drawer appeared to contain only the controlled Broker field.
 */
import { expect, test } from "@playwright/test";

test("parsed upload values survive the Ant form rerender", async ({ page }) => {
  await page.route("**/api/upload", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        message: "Sheet parsed, but some details need review before saving.",
        documentKey: "documents/e2e/source.png",
        contentHash: "parsed-defaults-e2e",
        data: {
          schemaVersion: 2,
          loadNumber: "R2402226",
          customerName: "RoadRunner Auto Transport",
          originSourceRole: "pickup_stop",
          destinationSourceRole: "delivery_stop",
          origin: "Rochester Penfield, NY",
          originAddress: "1 Sebastian Drive, Rochester Penfield, NY 14526",
          destination: "Wilmington, DE",
          destinationAddress: "21 Millside Drive, Wilmington, DE 19801",
          pickupDate: "2026-08-14",
          vehicleInfo: "2017 Chevrolet Tahoe",
          declaredVehicleCount: 1,
          vehicleCount: 1,
          vehicles: [
            {
              vehicleInfo: "2017 Chevrolet Tahoe",
              vehicleType: "SUV",
            },
          ],
          paymentTerms: "ACH/direct deposit (2 business days after delivery)",
          specialInstructions: "Call before pickup",
          needsReview: true,
        },
      }),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "New Load" }).click();
  const drawer = page.getByRole("dialog", { name: "New load" });
  await drawer.locator('input[type="file"]').setInputFiles({
    name: "ratecon.png",
    mimeType: "image/png",
    buffer: Buffer.from("e2e parsed-default fixture"),
  });

  await expect(
    drawer.getByRole("combobox", { name: "Customer" })
  ).toHaveValue("RoadRunner Auto Transport");
  await expect(drawer.getByLabel("Load / Order ID")).toHaveValue("R2402226");
  await expect(drawer.getByLabel("Year / make / model")).toHaveValue(
    "2017 Chevrolet Tahoe"
  );
  await expect(drawer.getByLabel("Type", { exact: true })).toHaveValue("SUV");
  await expect(drawer.getByLabel("Origin", { exact: true })).toHaveValue(
    "Rochester Penfield, NY"
  );
  await expect(drawer.getByLabel("Destination", { exact: true })).toHaveValue(
    "Wilmington, DE"
  );
  await expect(drawer.getByLabel("Pickup address")).toHaveValue(
    "1 Sebastian Drive, Rochester Penfield, NY 14526"
  );
  await expect(drawer.getByLabel("Delivery address")).toHaveValue(
    "21 Millside Drive, Wilmington, DE 19801"
  );
  await expect(drawer.getByLabel("Pickup date", { exact: true })).toHaveValue(
    "2026-08-14"
  );
  await expect(
    drawer.getByPlaceholder("Enter broker payment terms…")
  ).toHaveValue("ACH/direct deposit (2 business days after delivery)");
  await expect(drawer.getByLabel("Special instructions")).toHaveValue(
    "Call before pickup"
  );
});
