import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { devices, type PlaywrightTestConfig } from "@playwright/test";

/** The env values below are set at load time (above), so never undefined. */
const env = (name: string): string => process.env[name] ?? "";

/**
 * Shared by the two e2e configs, which run one after the other (`npm run test:e2e`): playwright.config.ts (Sign in
 * with Microsoft not configured, as in production) and playwright.microsoft.config.ts (configured, against the
 * loopback fake Entra). Same ports, never at the same time.
 */
export const PORT = Number(process.env.E2E_PORT ?? 3200);
export const BASE_URL = `http://localhost:${PORT}`;

// Computed once in the runner process; workers inherit it through the environment. A data dir made here (not passed
// in) is this run's alone and is removed by the global teardown.
if (!process.env.E2E_DATA_DIR) {
  process.env.E2E_DATA_DIR = mkdtempSync(path.join(tmpdir(), "rosgrader-e2e-"));
  process.env.E2E_DATA_DIR_OWNED = "1";
}
process.env.E2E_SECRET_KEY ??= randomBytes(32).toString("base64");
process.env.E2E_RELAY_SECRET ??= randomBytes(24).toString("hex");

/** Synthetic Uni-ID stack (services/relay/scripts/e2e-stack.ts): relay + fake Moodle + fake Microsoft IdP. */
export const RELAY_STACK = { relay: 3291, moodle: 3292, idp: 3293 } as const;
/** Hermetic checker stub (e2e/support/fake-checker.ts) serving reports built from the checker's golden answers. */
export const FAKE_CHECKER_PORT = 3294;
/** Hermetic OpenAI-compatible server (e2e/support/fake-ai.ts) standing in for a grader's AI provider. */
export const FAKE_AI_PORT = 3295; // keep in sync with e2e/support/ai-constants.ts
/** Synthetic Microsoft Entra (e2e/support/fake-oidc.ts) for Sign in with Microsoft (S14). */
export const FAKE_OIDC_PORT = 3296;
/** Must match src/lib/auth/microsoft/fake-provider.ts (FAKE_TENANT, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET). */
export const FAKE_MS = {
  tenant: "11111111-2222-4333-8444-555555555555",
  clientId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  clientSecret: "synthetic-client-secret-0123456789",
} as const;
process.env.E2E_AI_LOG ??= path.join(process.env.E2E_DATA_DIR, "fake-ai-last-request.json");

/** Specs that need Sign in with Microsoft configured; only playwright.microsoft.config.ts runs them. */
export const MICROSOFT_SPECS = ["**/microsoft.spec.ts", "**/screenshots-s14.spec.ts"];

/** Everything but the server list and which specs run. */
export const BASE_CONFIG: PlaywrightTestConfig = {
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"]],
  globalTeardown: "./e2e/support/teardown.ts",
  timeout: 60_000,
  // The suite runs against `next dev`, which compiles each route on its first visit: on CI runners a first
  // client navigation can take longer than Playwright's 5 s default for a single assertion.
  expect: { timeout: 15_000 },
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    channel: process.env.PW_CHANNEL || undefined,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], channel: process.env.PW_CHANNEL || undefined } }],
};

/**
 * The servers both configs start. `microsoft`: the fake Entra plus the MS_* env on the dev server. Each config run
 * gets its own temp DATA_DIR (a fresh database), set above when the config is loaded.
 */
export function e2eServers({ microsoft }: { microsoft: boolean }): NonNullable<PlaywrightTestConfig["webServer"]> {
  return [
    {
      // Needs `npm ci` in services/relay. Loopback only, synthetic accounts only.
      command: "npm --prefix ../../services/relay run e2e-stack",
      url: `http://127.0.0.1:${RELAY_STACK.relay}/healthz`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        RELAY_SHARED_SECRET: env("E2E_RELAY_SECRET"),
        E2E_RELAY_PORT: String(RELAY_STACK.relay),
        E2E_MOODLE_PORT: String(RELAY_STACK.moodle),
        E2E_IDP_PORT: String(RELAY_STACK.idp),
        RELAY_BROWSER_CHANNEL: env("PW_CHANNEL"),
      },
    },
    {
      command: "npx tsx e2e/support/fake-checker.ts",
      url: `http://127.0.0.1:${FAKE_CHECKER_PORT}/health`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: { E2E_CHECKER_PORT: String(FAKE_CHECKER_PORT) },
    },
    {
      command: "npx tsx e2e/support/fake-ai.ts",
      url: `http://127.0.0.1:${FAKE_AI_PORT}/health`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: { E2E_AI_PORT: String(FAKE_AI_PORT), E2E_AI_LOG: env("E2E_AI_LOG") },
    },
    ...(microsoft
      ? [
          {
            command: "npx tsx e2e/support/fake-oidc.ts",
            url: `http://127.0.0.1:${FAKE_OIDC_PORT}/health`,
            timeout: 60_000,
            reuseExistingServer: false,
            env: { E2E_OIDC_PORT: String(FAKE_OIDC_PORT) },
          },
        ]
      : []),
    {
      // Dev server: the dev login stub is impossible under NODE_ENV=production (next start).
      command: `npx next dev -p ${PORT}`,
      url: `${BASE_URL}/login`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: {
        DATA_DIR: env("E2E_DATA_DIR"),
        ROSGRADER_SECRET_KEY: env("E2E_SECRET_KEY"),
        ROSGRADER_BOOTSTRAP_ADMIN_EMAIL: "admin.bootstrap@example.test",
        ROSGRADER_DEV_LOGIN: "1",
        ROSGRADER_BASE_URL: BASE_URL,
        ROSGRADER_LOGIN_MODE: "relay",
        ROSGRADER_RELAY_URL: `http://127.0.0.1:${RELAY_STACK.relay}`,
        MOODLE_URL: `http://127.0.0.1:${RELAY_STACK.moodle}`,
        RELAY_SHARED_SECRET: env("E2E_RELAY_SECRET"),
        CHECKER_URL: `http://127.0.0.1:${FAKE_CHECKER_PORT}`,
        // Sign in with Microsoft against the loopback fake (plain http is accepted only on loopback, never in production)
        ...(microsoft
          ? {
              MS_TENANT_ID: FAKE_MS.tenant,
              MS_CLIENT_ID: FAKE_MS.clientId,
              MS_CLIENT_SECRET: FAKE_MS.clientSecret,
              MS_AUTHORITY: `http://127.0.0.1:${FAKE_OIDC_PORT}/${FAKE_MS.tenant}/v2.0`,
            }
          : {}),
        // in-memory responses sheet (app/(app)/_lib/sheets.ts), never in production
        // the "custom" AI provider may point at the loopback fake (an admin opt-in, like the HPC server)
        ROSGRADER_AI_ALLOWED_HOSTS: "127.0.0.1",
        // the built-in presets (Gemini, Groq, …) are sent to the loopback fake too — honoured only with ROSGRADER_E2E=1, a
        // loopback http URL and never in production (lib/ai/providers.ts presetBaseUrlOverride)
        ROSGRADER_E2E: "1",
        ROSGRADER_AI_PRESET_BASE_URL_OVERRIDE: `http://127.0.0.1:${FAKE_AI_PORT}/v1`,
        // dev mail capture keeps invite links readable only because the e2e specs redeem them (default: redacted)
        MAIL_DEV_KEEP_TOKENS: "1",
        E2E_FAKE_SHEETS: "1",
        // synthetic Google Forms from fixtures/forms for "Load sheet" (S17) — also needs ROSGRADER_E2E=1 (set above)
        // and a development/test NODE_ENV (lib/rubrics/form-source.ts isE2eSeamEnabled)
        E2E_FAKE_FORMS: "1",
        // in-memory Moodle for Publish (e2e/zz-go-live.spec.ts); never in production
        E2E_FAKE_MOODLE_PUBLISH: "1",
        // Admin → Storage: `<DATA_DIR>/e2e-disk.json` stands in for the disk (lib/retention/usage.ts); never in production
        E2E_FAKE_DISK: "1",
        // no 04:00 cleanup in the middle of a run: specs start it themselves ("Run cleanup now")
        ROSGRADER_RETENTION_SCHEDULE: "0",
        ROSGRADER_RESPONSES_SYNC_SCHEDULE: "0",
        // Safe mode (S5): "0" leaves the decision to the admin setting, which starts as safe — so the whole suite runs
        // in safe mode (grades are test grades) with only the synthetic sandbox targets allowlisted.
        ROSGRADER_SAFE_MODE: "0",
        ROSGRADER_SAFE_SHEET_IDS: "1SyntheticResponsesSheet0123456789",
        ROSGRADER_SAFE_MOODLE_COURSES: "",
        ROSGRADER_SAFE_MAIL_TO: ["emailed.grader", "resent.grader", "grader.bravo", "grader.charlie"].map((n) => `${n}@example.test`).join(","),
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ];
}
