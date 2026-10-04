import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { closeContexts, newContext } from "./support/contexts";
import { seedCourse } from "./support/seed";

/**
 * Opt-in captures for the S28a pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s28a.spec.ts
 * → $SCREENSHOTS_DIR (default docs/screens)/s28a-submissions-{1440,390,320}-{light,dark}.png. Synthetic data only.
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.afterEach(closeContexts);
const OUT = process.env.SCREENSHOTS_DIR || path.resolve(__dirname, "../../../docs/screens");
const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390, 320] as const;

async function signIn(browser: Browser, width: number, scheme: (typeof SCHEMES)[number]): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width, height: width === 1440 ? 900 : 844 }, colorScheme: scheme })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill("admin.bootstrap@example.test");
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("S28a screens: a task's Submissions tab", async ({ browser }) => {
  test.setTimeout(180_000);
  const demo = seedCourse();
  for (const width of WIDTHS) {
    for (const scheme of SCHEMES) {
      const page = await signIn(browser, width, scheme);
      await page.goto(`/admin/tasks/${demo.tasks.t2.id}/submissions`);
      await expect(page.getByTestId("submission-row").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(OUT, `s28a-submissions-${width}-${scheme}.png`), animations: "disabled", fullPage: true });
    }
  }
});
