import { defineConfig, devices } from "@playwright/test";
import { STORAGE_STATE } from "./e2e/global-setup";

/**
 * Playwright E2E config for BillingClerk (Next 16 / React 19).
 *
 * Separation from vitest: vitest's include globs cover the src and tests dirs
 * (*.test.ts). Playwright specs live in ./e2e and are named *.spec.ts, so the
 * two runners never pick up each other's files. Run E2E with
 * `npm run test:e2e`, units with `npm test`.
 *
 * webServer: Playwright boots the app itself (so `npm run test:e2e` is one
 * command). By default it runs the PRODUCTION build (`next build && next start`)
 * for a realistic, non-HMR target; set E2E_WEBSERVER_CMD to override (e.g.
 * "npm run dev" for a faster local loop). The server inherits the runner's env,
 * so DATABASE_URL (test DB) and BETTER_AUTH_SECRET (must match the cookie
 * signer) flow through. reuseExistingServer lets you point at an already-running
 * dev server locally.
 *
 * Auth: global-setup seeds a tenant and writes a signed-session storageState;
 * every test starts authenticated via `use.storageState`. The bypass is gated by
 * e2e/env-guard.ts (E2E_TEST_MODE=1, not production, test DB) — see that file.
 */
const PORT = Number(process.env.E2E_PORT ?? 3000);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts$/,
  // tma-screenshots is a capture tool, not an assertion lane ("Not part of
  // the assertion lanes — run explicitly", its own header comment) — it
  // rewrites the checked-in docs/tma/screenshots/phase-3/*.webp fixtures as a
  // side effect, so a bare full-suite run must never pick it up.
  testIgnore: /tma-(?:accessibility|signing|ui|screenshots)\.spec\.ts$/,
  globalSetup: "./e2e/global-setup.ts",
  // Specs share ONE seeded tenant (global-setup), so they read/sort/filter the
  // same rows — they must run serially or they race on shared state. Per-tenant
  // isolation (e2e/fixtures.ts) would let this go parallel later.
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // Retain a diagnostic retry, but never certify a passed retry as a clean gate.
  failOnFlakyTests: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  timeout: 30_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL: BASE_URL,
    storageState: STORAGE_STATE,
    // Keep the actual failed attempt, including when a diagnostic retry passes.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  webServer: {
    command:
      process.env.E2E_WEBSERVER_CMD ??
      `npm run build && npx next start -p ${PORT}`,
    url: BASE_URL,
    // Don't restart a server you already have running locally.
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    // The app server MUST see the same secret the cookie was signed with and the
    // test DB. We forward them explicitly so an inherited shell that lacks them
    // still gets a consistent config; E2E_TEST_MODE is forwarded too so any
    // app-side test affordances (none today) would also be aware.
    env: {
      NODE_ENV: process.env.NODE_ENV ?? "test",
      E2E_TEST_MODE: process.env.E2E_TEST_MODE ?? "1",
      // E2E_SERVER_DATABASE_URL splits the roles: the APP SERVER connects as
      // rls_app (NOBYPASSRLS — prod parity: policies enforced, constraint
      // errors surface prod-shaped), while the Playwright process (seeding,
      // env-guard) keeps the owner URL in DATABASE_URL to write fixtures
      // across orgs. Unset ⇒ old single-URL behavior.
      DATABASE_URL: process.env.E2E_SERVER_DATABASE_URL ?? process.env.DATABASE_URL ?? "",
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "",
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? BASE_URL,
    },
  },
});
