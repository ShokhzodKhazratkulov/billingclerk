/**
 * Owner-reported Add Load Payment Terms regression (D-2026-0813-19).
 *
 * This is deliberately a real UI → POST /api/loads → response journey. A
 * source-only option assertion cannot prove the Ant popup is operable inside
 * the Drawer, the selected value reaches React Hook Form, or the server stores
 * the exact canonical term.
 */
import { test, expect } from "./fixtures";

const EXPECTED_TERMS = [
  "Immediately",
  "2 business days (Quick Pay)",
  "5 business days",
  "7 business days",
  "10 business days",
  "15 business days",
  "20 business days",
  "30 business days",
  "45 business days",
  "60 business days",
  "Net 7",
  "Net 10",
  "Net 15",
  "Net 30",
  "Net 45",
  "Net 60",
  "Net 90",
] as const;

test("Payment Terms is a keyboard-operable dropdown and persists its canonical value", async ({
  isolatedContext,
}) => {
  const page = await isolatedContext.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "New Load" }).click();

  const drawer = page.getByRole("dialog", { name: "New load" });
  await drawer
    .getByRole("button", { name: "Enter manually", exact: true })
    .click();

  const terms = drawer.getByRole("combobox", { name: "Payment terms" });
  await expect(terms).toBeVisible();
  // rc-select serializes a closed combobox as either "false" (production)
  // or an empty attribute (development). The behavioral contract is simply
  // that it is not expanded until the operator opens it.
  await expect(terms).not.toHaveAttribute("aria-expanded", "true");
  await expect(drawer.getByPlaceholder("Enter broker payment terms…")).toHaveCount(0);

  // Keyboard-open the real Ant popup. Virtualization is intentionally off for
  // this short list, so all choices remain in the accessibility tree.
  await terms.focus();
  await terms.press("Enter");
  await expect(terms).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("option")).toHaveCount(EXPECTED_TERMS.length + 1);
  for (const term of EXPECTED_TERMS) {
    await expect(page.getByRole("option", { name: term, exact: true })).toBeAttached();
  }
  await terms.press("Escape");
  await expect(terms).not.toHaveAttribute("aria-expanded", "true");

  // The explicit custom path remains typeable and preserves unusual parsed or
  // broker-specific wording; choosing a preset replaces it visibly and on wire.
  await terms.click();
  await page.getByRole("option", { name: "Other…", exact: true }).click();
  const custom = drawer.getByPlaceholder("Enter broker payment terms…");
  await expect(custom).toBeVisible();
  await custom.fill("ACH 21");
  await expect(custom).toHaveValue("ACH 21");

  await terms.click();
  await page
    .getByRole("option", { name: "45 business days", exact: true })
    .click();
  await expect(custom).toHaveCount(0);
  await expect(terms.locator("xpath=..")).toHaveAttribute("title", "45 business days");

  await drawer
    .getByRole("combobox", { name: "Customer" })
    .fill("Payment Terms E2E Broker");
  await drawer.getByLabel("Load / Order ID").fill("PAYMENT-TERMS-E2E");
  await drawer.getByLabel("Origin", { exact: true }).fill("Chicago, IL");
  await drawer.getByLabel("Destination", { exact: true }).fill("Dallas, TX");
  await drawer.getByLabel("Pickup date", { exact: true }).fill("2026-08-13");
  await drawer.getByLabel("Gross rate", { exact: true }).fill("1000.00");
  await drawer.getByLabel("Driver pay", { exact: true }).fill("900.00");
  await drawer.getByLabel("Payment method", { exact: true }).click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: /^BILL — invoice \/ AR$/ })
    .click();

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/loads") &&
      response.request().method() === "POST"
  );
  await drawer.getByRole("button", { name: "Create load" }).click();
  const response = await responsePromise;

  const requestBody = JSON.parse(response.request().postData() ?? "{}") as {
    paymentTerms?: string;
  };
  const responseBody = (await response.json()) as {
    id?: string;
    paymentTerms?: string | null;
  };
  expect(response.status()).toBe(200);
  expect(requestBody.paymentTerms).toBe("45 business days");
  expect(responseBody.id).toBeTruthy();
  expect(responseBody.paymentTerms).toBe("45 business days");
  await expect(drawer).not.toBeVisible();
  await expect(page.getByText("Load added.", { exact: true })).toBeVisible();
});
