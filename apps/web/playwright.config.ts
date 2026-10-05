import { defineConfig } from "@playwright/test";
import { BASE_CONFIG, e2eServers, LEGACY_SIGNIN_SPECS } from "./e2e/support/servers";

export { FAKE_AI_PORT, FAKE_CHECKER_PORT, FAKE_MS, FAKE_OIDC_PORT, RELAY_STACK } from "./e2e/support/servers";

/**
 * The main e2e run, as in production: people sign in with email + password (S33), the TalTech sign-in flag is off and
 * Sign in with Microsoft is not configured. The Microsoft and Uni-ID relay sign-in specs run afterwards under
 * playwright.microsoft.config.ts and playwright.legacy.config.ts (`npm run test:e2e` runs all of them).
 */
export default defineConfig({
  ...BASE_CONFIG,
  testDir: "./e2e",
  // Mockup captures are opt-in: SCREENSHOTS=1 npx playwright test e2e/screenshots.spec.ts
  testIgnore: [...LEGACY_SIGNIN_SPECS, ...(process.env.SCREENSHOTS ? [] : ["**/screenshots.spec.ts"])],
  webServer: e2eServers({ microsoft: false }),
});
