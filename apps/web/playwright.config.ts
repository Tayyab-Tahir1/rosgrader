import { defineConfig } from "@playwright/test";
import { BASE_CONFIG, e2eServers, MICROSOFT_SPECS } from "./e2e/support/servers";

export { FAKE_AI_PORT, FAKE_CHECKER_PORT, FAKE_MS, FAKE_OIDC_PORT, RELAY_STACK } from "./e2e/support/servers";

/**
 * The main e2e run: Sign in with Microsoft **not** configured, as in production (TalTech blocks the app registration,
 * S15), so the password form hands off to the Moodle-link sign-in. The Microsoft specs run afterwards under
 * playwright.microsoft.config.ts (`npm run test:e2e` runs both).
 */
export default defineConfig({
  ...BASE_CONFIG,
  testDir: "./e2e",
  // Mockup captures are opt-in: SCREENSHOTS=1 npx playwright test e2e/screenshots.spec.ts
  testIgnore: [...MICROSOFT_SPECS, ...(process.env.SCREENSHOTS ? [] : ["**/screenshots.spec.ts"])],
  webServer: e2eServers({ microsoft: false }),
});
