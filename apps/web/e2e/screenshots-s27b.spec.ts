import { writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { sheetGradings } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * Opt-in captures for the S27b pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s27b.spec.ts
 * → docs/screens/s27b-{queue-history,past-grading,admin-past-grading}-{1440,390}-{light,dark}.png. Synthetic imported
 * gradings only; they are removed again afterwards.
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);
test.afterEach(closeContexts);
const OUT = path.resolve(__dirname, "../../../docs/screens");
const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;
type Scheme = (typeof SCHEMES)[number];
const REF = "s27b-screenshots";

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  // a calm disk, so no storage warning sits over the admin capture
  writeFileSync(path.join(process.env.E2E_DATA_DIR!, "e2e-disk.json"), JSON.stringify({ usedPercent: 42 }));
  const db = e2eDb();
  db.delete(sheetGradings).where(eq(sheetGradings.sourceRef, REF)).run();
  const tasks = [demo.tasks.t1, demo.tasks.t2, demo.tasks.t31];
  const now = new Date();
  // Bravo graded most; Alpha and Charlie some; a deterministic spread of grades from the 40s to 100
  const graders = [demo.graders[1], demo.graders[1], demo.graders[0], demo.graders[2]];
  tasks.forEach((task, ti) => {
    demo.students.slice(0, 20 - ti * 4).forEach((student, si) => {
      const grader = graders[(si + ti) % graders.length];
      const raw = 42 + ((si * 37 + ti * 23) % 59);
      db.insert(sheetGradings)
        .values({
          taskId: task.id,
          studentId: student.id,
          graderUserId: grader.id,
          graderLabel: grader.email,
          gradedAt: new Date(Date.UTC(2026, 2, 3 + ti * 14 + (si % 9), 9 + (si % 8), (si * 7) % 60)),
          grade: si % 11 === 7 ? null : si % 3 === 0 ? raw + 0.5 : Math.min(100, raw),
          answers: { "Criterion 1. The package builds": "Yes", "Criterion 2. The node publishes on /velocity": si % 2 ? "Yes" : "No", "Criterion 3. Screenshots": "Yes" },
          commentStudent: "Synthetic comment: clean package; check the timer period next time.",
          source: si % 4 === 0 ? "sheet" : "upload",
          sourceRef: REF,
          rowKey: `${REF}|${ti}|${si}`,
          importedAt: now,
          updatedAt: now,
        })
        .run();
    });
  });
});
test.afterAll(() => {
  e2eDb().delete(sheetGradings).where(eq(sheetGradings.sourceRef, REF)).run();
});

async function open(browser: Browser, email: string, width: number, scheme: Scheme): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function shot(page: Page, name: string, width: number, scheme: Scheme) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} ${width} ${scheme}: no horizontal scroll`).toBe(true);
  await page.screenshot({ path: path.join(OUT, `s27b-${name}-${width}-${scheme}.png`), animations: "disabled", fullPage: true });
}

test("My queue → History, and /queue/history, for a grader", async ({ browser }) => {
  for (const scheme of SCHEMES)
    for (const width of WIDTHS) {
      const page = await open(browser, demo.graders[1].email, width, scheme);
      await page.goto("/queue");
      const history = page.getByTestId("my-history");
      await expect(history.getByTestId("history-task")).toHaveCount(3);
      await shot(page, "queue-history", width, scheme);
      await page.goto("/queue/history");
      await expect(page.getByTestId("history-row").first()).toBeVisible();
      // S46: KPIs and the four charts above the table; one of the grader's own rows open, in place
      await expect(page.getByTestId("chart-task-bars")).toBeVisible();
      await page.getByRole("button", { name: /^(Answers and comment|Comment and adjustments): / }).first().click();
      await expect(page.getByText(/^To the student:/).first()).toBeVisible();
      await shot(page, "past-grading", width, scheme);
      await page.context().close();
    }
});

test("the admin's Past grading tab", async ({ browser }) => {
  for (const scheme of SCHEMES)
    for (const width of WIDTHS) {
      const page = await open(browser, "admin.bootstrap@example.test", width, scheme);
      await page.goto("/admin/import-export/history");
      await expect(page.getByTestId("grader-bar").first()).toBeVisible();
      await shot(page, "admin-past-grading", width, scheme);
      await page.context().close();
    }
});
