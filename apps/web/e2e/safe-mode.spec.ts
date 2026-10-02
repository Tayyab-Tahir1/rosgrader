import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { grades, tasks } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, prepareReview, seedCourse } from "./support/seed";

/** Safe mode (PLAN §3): banner everywhere, grades saved as test grades, nothing sent to a real sheet. */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
  // a responses sheet that is NOT on the sandbox allowlist: its rows must be blocked
  e2eDb().update(tasks).set({ responsesSheetId: "1RealResponsesSheetNotAllowlisted0001" }).where(eq(tasks.id, demo.tasks.t2.id)).run();
});

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function answerNeedsYou(sheet: Locator) {
  await sheet.getByRole("tab", { name: /Needs you/ }).click();
  for (let i = 0; i < 80; i++) {
    const unit = sheet.getByTestId("sheet-unit").first();
    if ((await unit.count()) === 0) break;
    const radio = unit.getByRole("radio").first();
    const box = unit.getByRole("checkbox").first();
    const select = unit.getByRole("combobox").first();
    const text = unit.getByRole("textbox").first();
    if (await radio.count()) await radio.check();
    else if (await box.count()) await box.check();
    else if (await select.count()) await select.selectOption({ index: 1 });
    else if (await text.count()) await text.fill("Good work — timer period fixed next time.");
    else break;
  }
}

test("the safe-mode banner is on every page, for graders and admins, and says it is forced or not", async ({ browser }) => {
  const grader = await signIn(browser, "grader.alpha@example.test");
  await expect(grader.getByTestId("safety-banner")).toContainText("Safe mode — nothing is sent to Moodle, Google Sheets or students");
  await grader.goto("/profile");
  await expect(grader.getByTestId("safety-banner")).toBeVisible();
  // env is "0" in the e2e server: the setting decides, so the banner does not say "forced"
  await expect(grader.getByTestId("safety-banner")).not.toContainText("forced by server config");
  await expect(grader.getByTestId("live-chip")).toHaveCount(0);
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/settings");
  await expect(admin.getByTestId("mode-status")).toContainText("Safe");
  await expect(admin.getByTestId("allow-sheets")).toContainText("1 entry");
});

test("a grade saved in safe mode is a test grade and its sheet row is 'Not sent — safe mode'", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  const student = demo.students[0];
  await page.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  const sheet = page.getByTestId("grading-sheet");
  await answerNeedsYou(sheet);
  await sheet.getByTestId("sheet-submit").click();
  await page.getByTestId("submit-summary").getByTestId("confirm-submit").click();
  const info = page.getByTestId("submitted-info");
  await expect(info).toContainText("Submitted by Grader Alpha");
  await expect(info.getByTestId("test-grade-chip")).toHaveText("Test grade");
  // the responses-sheet row waits for the reviewing admin; only the approval sends it (and safe mode then holds it back)
  await expect(info.getByTestId("sheet-after-approval")).toBeVisible();
  let stored = e2eDb().select().from(grades).where(and(eq(grades.taskId, demo.tasks.t2.id), eq(grades.studentId, student.id))).get()!;
  expect(stored).toMatchObject({ isTest: true, sheetStatus: "pending" });
  const reviewer = await signIn(page.context().browser()!, "admin.bootstrap@example.test");
  await reviewer.goto(`/review/${demo.tasks.t2.id}/${student.id}?review=1`);
  await reviewer.getByTestId("approve-button").click();
  await expect.poll(() => e2eDb().select().from(grades).where(eq(grades.id, stored.id)).get()?.sheetStatus).toBe("skipped_safe_mode");
  stored = e2eDb().select().from(grades).where(eq(grades.id, stored.id)).get()!;
  expect(stored).toMatchObject({ isTest: true, reviewStatus: "approved" });
  await page.reload();
  await expect(page.getByTestId("submitted-info").getByTestId("sheet-skipped")).toHaveText("Not sent — safe mode");

  // the queue and the admin's grades page mark it too
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  await expect(page.locator(`[data-testid=queue-row][data-student="${student.fullName}"]`).getByTestId("test-grade-chip")).toBeVisible();
  const admin = await signIn(page.context().browser()!, "admin.bootstrap@example.test");
  await admin.goto(`/admin/tasks/${demo.tasks.t2.id}/grades`);
  await expect(admin.locator(`[data-testid=score-row][data-student="${student.fullName}"]`).getByTestId("test-grade-chip")).toBeVisible();
});
