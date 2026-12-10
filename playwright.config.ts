import { defineConfig } from "@playwright/test";
import { join } from "node:path";
import { tmpdir } from "node:os";

const e2eRunId = process.env.GITHUB_RUN_ID || `local-${Date.now()}`;
export const E2E_DATA_DIR = process.env.E2E_DATA_DIR || join(tmpdir(), `edms-e2e-${e2eRunId}`);
export const E2E_AUTH_FILE = join(E2E_DATA_DIR, "admin-storage-state.json");

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }], ["json", { outputFile: "test-results/results.json" }]],
  outputDir: "test-results",
  use: {
    baseURL: "http://127.0.0.1:3000",
    headless: true,
    viewport: { width: 1280, height: 800 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    storageState: E2E_AUTH_FILE,
  },
  projects: [
    { name: "setup", testMatch: /\.setup\.ts$/, use: { storageState: undefined } },
    { name: "chromium", dependencies: ["setup"] },
  ],
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1 --port 3000",
    url: "http://127.0.0.1:3000/api/health",
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NODE_ENV: "production",
      AUTH_SECRET: "e2e-only-not-a-production-secret-0123456789abcdef",
      DATABASE_URL: `file:${E2E_DATA_DIR}/edms.db`,
      EDMS_DATA_DIR: E2E_DATA_DIR,
      EDMS_STORAGE_DIR: join(E2E_DATA_DIR, "storage"),
      EDMS_SCRIPTS_DIR: join(E2E_DATA_DIR, "scripts"),
      EDMS_SEED_DEMO_DATA: "false",
      EDMS_LOOPBACK_TOKEN: "",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
