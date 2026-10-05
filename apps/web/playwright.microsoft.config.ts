import { defineConfig } from "@playwright/test";
import { BASE_CONFIG, e2eServers, MICROSOFT_SPECS } from "./e2e/support/servers";

/**
 * Sign in with Microsoft configured against the loopback fake Entra (S14), with the operator's TalTech sign-in flag on
 * (S33). Runs after the main config (`npm run test:e2e`), on the same ports with a fresh database: Next 16 allows one
 * `next dev` per app directory.
 */
export default defineConfig({
  ...BASE_CONFIG,
  testDir: "./e2e",
  testMatch: MICROSOFT_SPECS,
  webServer: e2eServers({ microsoft: true, taltech: true }),
});
