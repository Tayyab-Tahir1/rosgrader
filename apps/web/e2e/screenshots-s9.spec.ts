import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { makeAnalysis } from "@/lib/allocation/testing/synthetic";
import { allocations, grades, submissions, users } from "@/lib/db/schema";
import { returnGrade } from "@/lib/review/review";
import { approveNow, editNow } from "@/lib/review/testing";
import { getTaskRubricVersionId, getVersionForGrading } from "@/lib/rubrics/repo";
import { unitsOf } from "@/lib/rubrics/model";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, gradeForScreens, prepareReview, seedCourse } from "./support/seed";

/**
 * Opt-in captures for the S9 pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s9.spec.ts
 * → docs/screens/s9-*-1440-{light,dark}.png (synthetic data only; the suite runs in safe mode, so these are test grades).
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);
const OUT = path.resolve(__dirname, "../../../docs/screens");
const SCHEMES = ["light", "dark"] as const;

let demo: DemoCourse;
let t2: number;
const gradeId = (studentIndex: number) =>
  e2eDb().select().from(grades).where(and(eq(grades.taskId, t2), eq(grades.studentId, demo.students[studentIndex].id), eq(grades.isCurrent, true))).get()!.id;

async function signIn(browser: Browser, email: string, scheme: (typeof SCHEMES)[number]): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width: 1440, height: 900 }, colorScheme: scheme })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function shot(page: Page, name: string, scheme: string, fullPage = false) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `s9-${name}-1440-${scheme}.png`), animations: "disabled", fullPage });
}

test("seed: grades in every review state", async ({ browser }) => {
  demo = seedCourse();
  prepareReview(demo);
  t2 = demo.tasks.t2.id;
  const db = e2eDb();
  const reviewer = { id: demo.admin.id, role: "admin" as const };
  // Grader Alpha opens Student 01 first, so the analysis report is cached for the screenshots
  const alpha = await signIn(browser, "grader.alpha@example.test", "light");
  await alpha.goto(`/review/${t2}/${demo.students[0].id}`);
  await expect(alpha.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  for (const i of [0, 9, 12, 15, 18, 20, 21]) gradeForScreens(demo, i);
  // an identical peer for Student 01 (Student 19 has the same archive) and a confirmed rotation override
  const sub = (i: number) => db.select().from(submissions).where(and(eq(submissions.taskId, t2), eq(submissions.studentId, demo.students[i].id))).get()!;
  makeAnalysis(db, sub(18), { pass: 12, fail: 1, needsHuman: 1 }, [{ studentId: demo.students[0].id, score: 0.93 }]);
  db.update(allocations).set({ overrideConfirmed: true }).where(and(eq(allocations.taskId, t2), eq(allocations.studentId, demo.students[21].id))).run();
  // Student 13 approved, Student 16 returned with a note, Student 19 edited and approved by the reviewer, Student 21 approved too
  approveNow(db, reviewer, gradeId(12));
  returnGrade(db, reviewer, gradeId(15), "The wheel-spacing rows look wrong — please re-check them against the URDF.");
  const versionId = getTaskRubricVersionId(db, t2)!;
  const rubric = getVersionForGrading(db, reviewer, versionId);
  const answers: Record<string, string | string[]> = { ...(db.select().from(grades).where(eq(grades.id, gradeId(18))).get()!.answers as Record<string, string>) };
  const grid = unitsOf(rubric).find((u) => u.kind === "grid_row" && u.options.length > 1)!;
  answers[grid.key] = grid.options[1].label;
  const first = db.select().from(users).where(eq(users.id, reviewer.id)).get()!;
  expect(first.graderCode).toBeTruthy();
  editNow(db, reviewer, { taskId: t2, studentId: demo.students[18].id, answers, rubricVersionId: versionId, confirmResubmit: true });
  approveNow(db, reviewer, gradeId(20));
});

for (const scheme of SCHEMES) {
  test(`reviewer: list and open grade (${scheme})`, async ({ browser }) => {
    const admin = await signIn(browser, "admin.bootstrap@example.test", scheme);
    await admin.goto(`/admin/review?task=${t2}`);
    await expect(admin.getByTestId("review-row").first()).toBeVisible();
    await expect(admin.getByTestId("nav-badge-review")).toBeVisible();
    await shot(admin, "review-list", scheme);
    await admin.getByTestId("approve-all-open").click();
    await expect(admin.getByTestId("approve-all-dialog")).toBeVisible();
    await admin.waitForTimeout(600);
    await shot(admin, "review-approve-all", scheme);
    await admin.keyboard.press("Escape");
    await admin.goto(`/review/${t2}/${demo.students[0].id}?review=1&tab=to_review&task=${t2}`);
    await expect(admin.getByTestId("review-actions")).toBeVisible();
    await expect(admin.getByTestId("grading-sheet")).toBeVisible();
    await admin.waitForTimeout(800);
    await shot(admin, "review-open-grade", scheme);
  });

  test(`grader: queue chips and the returned note (${scheme})`, async ({ browser }) => {
    const alpha = await signIn(browser, "grader.alpha@example.test", scheme);
    await alpha.goto(`/queue/${t2}`);
    await expect(alpha.getByTestId("returned-notes")).toBeVisible();
    await shot(alpha, "grader-queue", scheme);
    await alpha.goto(`/review/${t2}/${demo.students[15].id}`);
    await expect(alpha.getByTestId("returned-banner")).toBeVisible();
    await shot(alpha, "grader-returned", scheme);
    await alpha.goto(`/review/${t2}/${demo.students[0].id}`);
    await expect(alpha.getByTestId("review-status")).toHaveText("Waiting for review");
    await shot(alpha, "grader-waiting", scheme);
  });

  test(`first admin: reviewer setting (${scheme})`, async ({ browser }) => {
    const admin = await signIn(browser, "admin.bootstrap@example.test", scheme);
    await admin.goto("/admin/settings");
    await expect(admin.getByTestId("reviewer-settings")).toBeVisible();
    await admin.getByTestId("reviewer-settings").scrollIntoViewIfNeeded();
    await shot(admin, "reviewer-setting", scheme);
  });
}
