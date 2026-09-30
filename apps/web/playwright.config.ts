import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3200);
const BASE_URL = `http://localhost:${PORT}`;

// Computed once in the runner process; workers inherit it through the environment.
process.env.E2E_DATA_DIR ??= mkdtempSync(path.join(tmpdir(), "rosgrader-e2e-"));
process.env.E2E_SECRET_KEY ??= randomBytes(32).toString("base64");

export default defineConfig({
  testDir: "./e2e",
  // Mockup captures are opt-in: SCREENSHOTS=1 npx playwright test e2e/screenshots.spec.ts
  testIgnore: process.env.SCREENSHOTS ? [] : ["**/screenshots.spec.ts"],
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    channel: process.env.PW_CHANNEL || undefined,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], channel: process.env.PW_CHANNEL || undefined } }],
  webServer: {
    // Dev server: the dev login stub is impossible under NODE_ENV=production (next start).
    command: `npx next dev -p ${PORT}`,
    url: `${BASE_URL}/login`,
    timeout: 180_000,
    reuseExistingServer: false,
    env: {
      DATA_DIR: process.env.E2E_DATA_DIR,
      ROSGRADER_SECRET_KEY: process.env.E2E_SECRET_KEY,
      ROSGRADER_BOOTSTRAP_ADMIN_EMAIL: "admin.bootstrap@example.test",
      ROSGRADER_DEV_LOGIN: "1",
      ROSGRADER_BASE_URL: BASE_URL,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
