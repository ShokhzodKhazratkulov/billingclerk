import { defineConfig } from "@playwright/test";
import { assertE2EAllowed } from "./e2e/env-guard";

// Explicitly started local app + disposable database; never launch production migrations.
assertE2EAllowed();
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3007";
if (!["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname)) {
  throw new Error("Frontend verification requires a local application.");
}

export default defineConfig({
  testDir: "./e2e",
  testMatch: ["frontend-workspace.spec.ts", "load-field-edit.spec.ts", "load-source-preview.spec.ts", "dispatch-workspace-layout.spec.ts"],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  outputDir: "test-results/frontend",
  use: { baseURL, browserName: "chromium", viewport: { width: 1440, height: 900 }, trace: "retain-on-failure", screenshot: "only-on-failure" },
});
