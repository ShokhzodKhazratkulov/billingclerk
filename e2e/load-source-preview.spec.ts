/** Source previews use synthetic uploads; extraction and create never reach the server. */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { type Page } from "@playwright/test";
import { expect, test } from "./fixtures";

type PreviewWindow = Window & { previewUrls: { created: string[]; revoked: string[] } };
const png = {
  name: "synthetic-rate-confirmation.png",
  mimeType: "image/png",
  buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRusAAAAASUVORK5CYII=", "base64"),
};
const parsedUpload = {
  success: true,
  documentKey: "documents/e2e/preview.png",
  contentHash: "synthetic-source-preview",
  data: {
    schemaVersion: 2, loadNumber: "PREVIEW-ONLY", customerName: "Preview customer",
    origin: "Seattle, WA", destination: "Portland, OR", declaredVehicleCount: 1,
    vehicleCount: 1, vehicles: [{ vehicleInfo: "2024 Test Sedan", vehicleType: "Sedan" }],
    needsReview: false,
  },
};

async function prepare(page: Page) {
  let createRequests = 0;
  await page.addInitScript(() => {
    const state = { created: [] as string[], revoked: [] as string[] };
    (window as unknown as PreviewWindow).previewUrls = state;
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { const url = create(blob); state.created.push(url); return url; };
    URL.revokeObjectURL = (url) => { state.revoked.push(url); revoke(url); };
  });
  await page.route("**/api/loads", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    createRequests++;
    await route.fulfill({ status: 503, json: { error: "Synthetic test: no load created." } });
  });
  await page.route("**/api/upload", (route) => route.fulfill({ status: 200, json: parsedUpload }));
  return () => expect(createRequests).toBe(0);
}

async function open(page: Page) {
  await page.getByRole("button", { name: "New Load", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "New load", exact: true });
  await expect(drawer).toBeVisible();
  return drawer;
}

async function wasRevoked(page: Page, url: string) {
  return page.evaluate((value) => (window as unknown as PreviewWindow).previewUrls.revoked.includes(value), url);
}

test("image preview survives Cancel and releases its URL on Start over and close", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const assertNoCreate = await prepare(page);
  await page.goto("/dispatch");
  const drawer = await open(page);
  await drawer.locator('input[type="file"]').setInputFiles(png);
  const source = drawer.getByRole("complementary", { name: "Rate confirmation source" });
  const image = source.getByRole("img", { name: "Imported rate confirmation" });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
  await expect(source.locator("iframe")).toHaveCount(0);
  const firstUrl = await image.getAttribute("src");
  expect(firstUrl).toMatch(/^blob:/);

  await drawer.getByRole("button", { name: /Start over/ }).click();
  await expect(source).toHaveCount(0);
  await expect.poll(() => wasRevoked(page, firstUrl!)).toBe(true);
  await drawer.locator('input[type="file"]').setInputFiles(png);
  await expect(image).toBeVisible();
  const secondUrl = await image.getAttribute("src");
  const origin = drawer.getByPlaceholder("Origin (City, ST)");
  await origin.fill("Tacoma, WA");
  await drawer.getByRole("button", { name: "Close panel" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Discard this load?");
  await clickAntDialogButton(confirm, "Cancel");
  await expect(origin).toHaveValue("Tacoma, WA");
  await expect(image).toHaveAttribute("src", secondUrl!);
  expect(await wasRevoked(page, secondUrl!)).toBe(false);
  await drawer.getByRole("button", { name: "Close panel" }).click();
  await clickAntDialogButton(confirm, "Discard");
  await expect(drawer).not.toBeVisible();
  await expect.poll(() => wasRevoked(page, secondUrl!)).toBe(true);
  await open(page);
  await expect(source).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Enter manually", exact: true })).toBeEnabled();
  assertNoCreate();
});

test("pasted source text is rendered literally without an active document frame", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const assertNoCreate = await prepare(page);
  await page.goto("/dispatch");
  const drawer = await open(page);
  const text = 'Seattle to Portland; <script>window.previewExecuted = true</script>';
  await drawer.locator("textarea").fill(text);
  await drawer.getByRole("button", { name: "Extract load details", exact: true }).click();
  const source = drawer.getByRole("complementary", { name: "Rate confirmation source" });
  await expect(source.locator("pre")).toHaveText(text);
  await expect(source.locator("iframe, img, script")).toHaveCount(0);
  const url = await source.getByRole("link", { name: "Download original" }).getAttribute("href");
  expect(url).toMatch(/^blob:/);
  await drawer.getByRole("button", { name: /Start over/ }).click();
  await expect.poll(() => wasRevoked(page, url!)).toBe(true);
  assertNoCreate();
});

test("closing during extraction leaves a clean usable next session", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const assertNoCreate = await prepare(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/upload", async (route) => {
    await pending;
    await route.fulfill({ status: 200, json: parsedUpload });
  });
  try {
    await page.goto("/dispatch");
    const drawer = await open(page);
    await drawer.locator('input[type="file"]').setInputFiles(png);
    await expect(drawer.getByText("Reading rate confirmation…", { exact: true })).toBeVisible();
    await drawer.getByRole("button", { name: "Close panel" }).click();
    await expect(drawer).not.toBeVisible();
    await open(page);
    await expect(drawer.getByRole("button", { name: "Enter manually", exact: true })).toBeEnabled();
    release();
    await expect(drawer.getByRole("complementary", { name: "Rate confirmation source" })).toHaveCount(0);
    await expect(drawer.getByText("Reading rate confirmation…", { exact: true })).toHaveCount(0);
    assertNoCreate();
  } finally { release(); }
});

test("Start over asks before discarding edited imported values", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const assertNoCreate = await prepare(page);
  await page.goto("/dispatch");
  const drawer = await open(page);
  await drawer.locator('input[type="file"]').setInputFiles(png);
  const origin = drawer.getByPlaceholder("Origin (City, ST)");
  await origin.fill("Tacoma, WA");
  const source = drawer.getByRole("complementary", { name: "Rate confirmation source" });
  const url = await source.getByRole("link", { name: "Download original" }).getAttribute("href");
  await drawer.getByRole("button", { name: /Start over/ }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Start over?");
  await clickAntDialogButton(confirm, "Cancel");
  await expect(origin).toHaveValue("Tacoma, WA");
  expect(await wasRevoked(page, url!)).toBe(false);
  await drawer.getByRole("button", { name: /Start over/ }).click();
  await clickAntDialogButton(confirm, "Start over");
  await expect(source).toHaveCount(0);
  await expect.poll(() => wasRevoked(page, url!)).toBe(true);
  assertNoCreate();
});

test("an in-flight create cannot be dismissed or reset; a failed save retains the preview", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await prepare(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  // This test exercises saving state with a synthetic failed response only.
  // The route is intercepted before any create request can reach the application.
  await page.route("**/api/loads", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await pending;
    await route.fulfill({ status: 503, json: { error: "Synthetic test: no load created." } });
  });
  try {
    await page.goto("/dispatch");
    const drawer = await open(page);
    await drawer.locator('input[type="file"]').setInputFiles(png);
    await drawer.getByLabel("Pickup date", { exact: true }).fill("2026-09-07");
    await drawer.getByLabel("Gross rate", { exact: true }).fill("1000.00");
    await drawer.getByLabel("Driver pay", { exact: true }).fill("900.00");
    await drawer.getByLabel("Payment method", { exact: true }).click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option")
      .filter({ hasText: /^BILL — invoice \/ AR$/ }).click();
    const sent = page.waitForRequest((request) => request.url().endsWith("/api/loads") && request.method() === "POST");
    await drawer.getByRole("button", { name: "Create load", exact: true }).click();
    await sent;
    await expect(drawer.getByRole("button", { name: "Close panel" })).toBeDisabled();
    await expect(drawer.getByRole("button", { name: /Start over/ })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    const response = page.waitForResponse((value) => value.url().endsWith("/api/loads") && value.request().method() === "POST");
    release();
    await response;
    await expect(drawer.getByRole("button", { name: "Close panel" })).toBeEnabled();
    await expect(drawer.getByRole("button", { name: /Start over/ })).toBeEnabled();
    await expect(drawer.getByRole("complementary", { name: "Rate confirmation source" })).toBeVisible();
    await expect(drawer.getByLabel("Gross rate", { exact: true })).toHaveValue("$1,000.00");
  } finally { release(); }
});
