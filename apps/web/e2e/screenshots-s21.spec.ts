import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { aiKeys, allocations, grades, users } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, prepareReview, seedCourse } from "./support/seed";

/**
 * Opt-in captures for the S21 pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s21.spec.ts
 * → docs/screens/s21-{grading-quick-key,app-text-s,app-text-m,app-text-l}-{1440,390}-{light,dark}.png (synthetic data only).
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.describe.configure({ mode: "serial" });
// each test loops over 4 (or 12) viewport/scheme captures, each a fresh sign-in
test.setTimeout(300_000);
test.afterEach(closeContexts);
const OUT = path.resolve(__dirname, "../../../docs/screens");
const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;
type Scheme = (typeof SCHEMES)[number];
const BRAVO = "grader.bravo@example.test";

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
});
test.afterAll(() => {
  e2eDb().update(users).set({ textSize: "m", codeZoom: 100 }).where(eq(users.email, BRAVO)).run();
});

async function open(browser: Browser, width: number, scheme: Scheme): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(BRAVO);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function shot(page: Page, name: string, width: number, scheme: Scheme) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `s21-${name}-${width}-${scheme}.png`), animations: "disabled", fullPage: true });
}

function bravoStudent(): number {
  const db = e2eDb();
  const bravo = demo.graders[1];
  db.delete(aiKeys).where(eq(aiKeys.userId, bravo.id)).run();
  // an ungraded student: the suggestions panel sits on a sheet that can still be edited
  const graded = new Set(db.select().from(grades).where(and(eq(grades.taskId, demo.tasks.t2.id), eq(grades.isCurrent, true))).all().map((g) => g.studentId));
  return db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, bravo.id))).all().find((a) => !graded.has(a.studentId))!.studentId;
}

test("grading page: one-step AI key setup in the suggestions panel", async ({ browser }) => {
  const student = bravoStudent();
  for (const scheme of SCHEMES)
    for (const width of WIDTHS) {
      const page = await open(browser, width, scheme);
      await page.goto(`/review/${demo.tasks.t2.id}/${student}`);
      await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
      // a copy-group student: close the pop-up, and let the opened file render before the capture
      const popup = page.getByTestId("copy-popup");
      if (await popup.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await popup.getByRole("button", { name: "Dismiss" }).click();
      await expect(popup).toBeHidden();
      if (width === 1440) await expect(page.locator("[data-line]").first()).toBeVisible({ timeout: 30_000 });
      const setup = page.getByTestId("quick-key-setup");
      await setup.scrollIntoViewIfNeeded();
      await expect(setup).toBeVisible();
      await shot(page, "grading-quick-key", width, scheme);
    }
});

test("the app at Small, Medium and Large text (profile with the Appearance section)", async ({ browser }) => {
  for (const size of ["s", "m", "l"] as const) {
    e2eDb().update(users).set({ textSize: size }).where(eq(users.email, BRAVO)).run();
    for (const scheme of SCHEMES)
      for (const width of WIDTHS) {
        const page = await open(browser, width, scheme);
        await page.goto("/profile");
        await expect(page.locator("html")).toHaveAttribute("data-text", size);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${size}/${width}`).toBe(true);
        await shot(page, `app-text-${size}`, width, scheme);
      }
  }
});
