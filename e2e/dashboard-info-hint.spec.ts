import { test, expect } from "./fixtures";

test("closing a dashboard metric explanation leaves its drill-down closed", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.goto("/");

  const headline = page.getByRole("region", { name: "Headline metrics" });
  const info = headline.getByRole("button", { name: "What is Outstanding AR?" });
  await expect(info).toBeVisible();
  await info.click();

  const explanation = page.getByRole("dialog", { name: "Outstanding AR" });
  await expect(explanation).toBeVisible();
  await expect(page.getByRole("button", { name: "Close panel" })).toHaveCount(0);
  await explanation.getByRole("button", { name: "Close" }).click();
  await expect(explanation).toBeHidden();
  await expect(page.getByRole("button", { name: "Close panel" })).toHaveCount(0);

  await headline.getByText("Outstanding AR", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Close panel" })).toBeVisible();
});
