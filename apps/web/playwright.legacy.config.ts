import { defineConfig } from "@playwright/test";
import { BASE_CONFIG, e2eServers, RELAY_SIGNIN_SPECS } from "./e2e/support/servers";

/**
 * The Uni-ID relay sign-in for people, behind the operator's emergency flag (S33, ROSGRADER_TALTECH_SIGNIN=1), with
 * Sign in with Microsoft not configured, as on the lab host. Runs last in `npm run test:e2e`, on a fresh database.
 */
export default defineConfig({
  ...BASE_CONFIG,
  testDir: "./e2e",
  testMatch: RELAY_SIGNIN_SPECS,
  webServer: e2eServers({ microsoft: false, taltech: true }),
});
