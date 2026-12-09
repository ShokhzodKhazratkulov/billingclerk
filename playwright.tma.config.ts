import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.TMA_E2E_PORT ?? 3317);
const BASE_URL =
  process.env.TMA_E2E_BASE_URL ?? `http://localhost:${PORT}`;

/**
 * Database-free browser coverage for the Telegram Mini App.
 *
 * The spec supplies a Telegram WebApp mock and intercepts every API request,
 * so this lane deliberately avoids the seeded tenant/global setup used by the
 * broader Playwright suite.
 */
export default defineConfig({
  testDir: "./e2e",
  // tma-screenshots is a capture lane, not an assertion lane: it is matched
  // here so it can share this database-free setup, and is selected explicitly
  // by name rather than running as part of the default suite.
  testMatch: /tma-(?:accessibility|signing|ui|screenshots)\.spec\.ts$/,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: "list",
  timeout: 45_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL: BASE_URL,
    colorScheme: "light",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "tma-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 1,
        hasTouch: true,
        isMobile: true,
      },
    },
  ],

  webServer: {
    command: `npx next dev -p ${PORT}`,
    url: `${BASE_URL}/tma`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
