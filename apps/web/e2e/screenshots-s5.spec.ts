import { type Browser, expect, type Page, test } from "@playwright/test";
import path from "node:path";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { closeContexts, newContext } from "./support/contexts";
import { seedCourse } from "./support/seed";

/**
 * Opt-in captures for the S5 pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s5.spec.ts
 * → docs/screens/s5-*.png (synthetic data only). Runs on the same server as the rest of the suite, in safe mode.
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);
const OUT = path.resolve(__dirname, "../../../docs/screens");

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
});

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("safe-mode banner and settings", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/overview");
  await expect(admin.getByTestId("safety-banner")).toBeVisible();
  await admin.screenshot({ path: path.join(OUT, "s5-safe-mode-banner.png") });
  await admin.goto("/admin/settings");
  await expect(admin.getByTestId("mode-status")).toBeVisible();
  await admin.screenshot({ path: path.join(OUT, "s5-safe-mode-settings.png"), fullPage: true });
  await admin.getByRole("button", { name: /Go live/ }).click();
  await expect(admin.getByTestId("go-live-dialog")).toBeVisible();
  await admin.waitForTimeout(600); // let the dialog's open animation finish
  await admin.screenshot({ path: path.join(OUT, "s5-go-live-dialog.png") });
});

test("outbox with a suppressed mail", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/users");
  await admin.getByRole("button", { name: "Invite" }).click();
  await admin.getByLabel(/Their TalTech email/).fill("someone.real@example.test");
  await admin.screenshot({ path: path.join(OUT, "s5-invite-dialog.png") });
  await admin.getByRole("button", { name: /Send .* invitation/ }).click();
  await expect(admin.getByTestId("invite-emailed")).toBeVisible();
  await admin.keyboard.press("Escape");
  await admin.goto("/admin/outbox");
  await expect(admin.getByTestId("outbox-row").filter({ hasText: "someone.real@example.test" })).toContainText("Suppressed", { timeout: 20_000 });
  await admin.screenshot({ path: path.join(OUT, "s5-outbox.png"), fullPage: true });
});
