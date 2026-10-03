import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { closeContexts, newContext } from "./support/contexts";
import { seedCourse } from "./support/seed";

/**
 * Opt-in captures for the S20 pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s20.spec.ts
 * → $SCREENSHOTS_DIR (default docs/screens)/s20-*-{1440,390}-{light,dark}.png. Synthetic data only, safe mode.
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);
const OUT = process.env.SCREENSHOTS_DIR || path.resolve(__dirname, "../../../docs/screens");
const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;

async function signIn(browser: Browser, email: string, width: number, scheme: (typeof SCHEMES)[number]): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function shot(page: Page, name: string, width: number, scheme: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `s20-${name}-${width}-${scheme}.png`), animations: "disabled", fullPage: true });
}

test("S20 screens: notifications, profile settings, outbox with the assignment mail, grade-by field", async ({ browser }) => {
  test.setTimeout(240_000);
  const demo = seedCourse();
  const admin = await signIn(browser, "admin.bootstrap@example.test", 1440, "light");
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  await admin.getByTestId("action-distribute").click();
  await admin.getByTestId("distribution-preview").getByRole("button", { name: /Apply · assign/ }).click();
  await expect(admin.getByTestId("distribution-preview")).toBeHidden();

  for (const width of WIDTHS) {
    for (const scheme of SCHEMES) {
      const grader = await signIn(browser, "grader.alpha@example.test", width, scheme);
      await grader.goto("/notifications");
      await expect(grader.getByTestId("notification").first()).toBeVisible();
      await shot(grader, "notifications", width, scheme);
      await grader.goto("/profile");
      await grader.locator("#notifications-title").scrollIntoViewIfNeeded();
      await shot(grader, "profile-notifications", width, scheme);

      const a = await signIn(browser, "admin.bootstrap@example.test", width, scheme);
      await a.goto("/admin/outbox");
      const row = a.getByTestId("outbox-row").filter({ hasText: "grader.alpha@example.test" }).filter({ hasText: "Students assigned" }).first();
      await row.getByText("What would have been sent").click();
      await shot(a, "outbox-assignment-mail", width, scheme);
      await a.goto(`/admin/tasks/${demo.tasks.t31.id}/settings`);
      await a.locator("#grade-by-title").scrollIntoViewIfNeeded();
      await shot(a, "task-grade-by", width, scheme);
    }
  }
});
