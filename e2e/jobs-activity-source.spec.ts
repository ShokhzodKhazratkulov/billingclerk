import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("Recorded activity opens the exact changed contact", async ({ page, request }) => {
  const name = `Activity source ${randomUUID().slice(0, 8)}`;
  const created = await request.post("/api/customers", { data: { name } });
  expect(created.status(), await created.text()).toBe(200);
  const customer = await created.json() as { id: string };

  try {
    await page.goto("/jobs?tab=activity");
    const receipt = page.locator("article").filter({ hasText: customer.id });
    await expect(receipt).toContainText("customer.create");

    const source = receipt.getByRole("link", { name: "Open contact" });
    await expect(source).toHaveAttribute("href", `/customers?contact=${customer.id}`);
    await source.click();

    await expect(page).toHaveURL(new RegExp(`/customers\\?contact=${customer.id}$`));
    await expect(page.getByRole("textbox", { name: "Company name" })).toHaveValue(name);
  } finally {
    const deleted = await request.delete("/api/customers", { data: { id: customer.id } });
    expect(deleted.status(), await deleted.text()).toBe(200);
  }
});
