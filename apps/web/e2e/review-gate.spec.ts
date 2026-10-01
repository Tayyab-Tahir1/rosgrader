import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { makeUser } from "@/lib/allocation/testing/synthetic";
import { courses, grades, users } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, gradeForScreens, prepareReview, seedCourse } from "./support/seed";

/**
 * S9: a grader's Submit goes to the reviewing admin, who approves, returns or edits it. Runs in safe mode (the
 * whole suite does), so these are test grades and Publish is a dry run.
 */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
let studentIndex: number;
const SECOND_ADMIN = "admin.second@example.test";

test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
  const db = e2eDb();
  // a second admin who joined after the bootstrap admin (the first admin = the reviewer by default)
  const bravo = makeUser(db, "admin", "Admin Second", SECOND_ADMIN, new Date(Date.now() + 60_000));
  db.update(users).set({ graderCode: "900777" }).where(eq(users.id, bravo.id)).run();
  // Student 01 is Grader Alpha's, to do on Task 2 and never opened
  studentIndex = 0;
});

test.afterEach(closeContexts);

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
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

test("grader submits → waiting for review; admin B sees it read-only; the reviewer returns it with a note", async ({ browser }) => {
  const grader = await signIn(browser, "grader.alpha@example.test");
  const student = demo.students[studentIndex];
  await grader.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  await expect(grader.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  const sheet = grader.getByTestId("grading-sheet");
  await answerNeedsYou(sheet);
  await sheet.getByTestId("sheet-submit").click();
  await grader.getByTestId("confirm-submit").click();
  await expect(sheet).toHaveAttribute("data-mode", "view", { timeout: 15_000 });
  await expect(grader.getByTestId("review-status")).toHaveText("Waiting for review");
  await grader.goto(`/queue/${demo.tasks.t2.id}`);
  await expect(grader.locator(`[data-testid=queue-row][data-student="${student.fullName}"]`).getByTestId("review-chip")).toHaveText("Submitted");

  // admin B: can look, has no buttons
  const bravo = await signIn(browser, SECOND_ADMIN);
  await bravo.goto(`/admin/review?task=${demo.tasks.t2.id}`);
  await expect(bravo.getByTestId("reviewer-line")).toContainText("Reviewer: Admin Bootstrap");
  const row = bravo.locator(`[data-testid=review-row][data-student="${student.fullName}"]`);
  await expect(row).toBeVisible();
  await expect(bravo.getByTestId("approve-all-open")).toHaveCount(0);
  await row.getByRole("link", { name: student.fullName }).click();
  await expect(bravo.getByTestId("reviewer-readonly")).toContainText("Admin Bootstrap");
  await expect(bravo.getByTestId("review-actions")).toHaveCount(0);
  await expect(bravo.getByRole("button", { name: /Edit and approve|Edit & resubmit/ })).toHaveCount(0);

  // the reviewer returns it with a note
  const reviewer = await signIn(browser, "admin.bootstrap@example.test");
  await reviewer.goto(`/admin/review?task=${demo.tasks.t2.id}`);
  await expect(reviewer.getByTestId("reviewer-line")).toContainText("You are the reviewing admin");
  await expect(reviewer.getByTestId("nav-badge-review")).toBeVisible();
  const mine = reviewer.locator(`[data-testid=review-row][data-student="${student.fullName}"]`);
  await expect(mine).toContainText("Grader Alpha");
  await mine.getByRole("link", { name: student.fullName }).click();
  await expect(reviewer.getByTestId("review-actions")).toBeVisible();
  await reviewer.getByTestId("return-button").click();
  await reviewer.getByLabel("Note for the grader").fill("Please re-check the wheel rows and the comment.");
  await reviewer.getByTestId("confirm-return").click();
  await expect(reviewer).toHaveURL(/\/admin\/review/);
  await reviewer.getByTestId("tab-returned").click();
  await expect(reviewer.locator(`[data-testid=review-row][data-student="${student.fullName}"]`)).toContainText("Returned: Please re-check");
});

test("the grader sees the note on the queue and the sheet, resubmits, and the reviewer edits and approves; the grader sees 'edited by'", async ({ browser }) => {
  const grader = await signIn(browser, "grader.alpha@example.test");
  const student = demo.students[studentIndex];
  await grader.goto(`/queue/${demo.tasks.t2.id}`);
  await expect(grader.getByTestId("returned-notes")).toContainText("Returned: Please re-check the wheel rows");
  await expect(grader.locator(`[data-testid=queue-row][data-student="${student.fullName}"]`).getByTestId("review-chip")).toHaveText("Returned");
  await grader.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  await expect(grader.getByTestId("returned-banner")).toContainText("Please re-check the wheel rows");
  await grader.getByRole("button", { name: "Edit & resubmit" }).click();
  await grader.getByRole("dialog").getByRole("button", { name: "Edit & resubmit" }).click();
  const sheet = grader.getByTestId("grading-sheet");
  await sheet.getByTestId("sheet-submit").click();
  await grader.getByTestId("confirm-submit").click();
  await expect(sheet).toHaveAttribute("data-mode", "view", { timeout: 15_000 });
  await expect(grader.getByTestId("review-status")).toHaveText("Waiting for review");
  await expect(grader.getByTestId("returned-banner")).toHaveCount(0);

  // the reviewer edits one answer and approves in one step
  const reviewer = await signIn(browser, "admin.bootstrap@example.test");
  await reviewer.goto(`/review/${demo.tasks.t2.id}/${student.id}?review=1&tab=to_review`);
  await reviewer.getByRole("button", { name: "Edit and approve" }).click();
  await reviewer.getByRole("dialog").getByRole("button", { name: "Edit and approve" }).click();
  const rsheet = reviewer.getByTestId("grading-sheet");
  await expect(rsheet).toHaveAttribute("data-mode", "complete");
  await rsheet.getByRole("tab", { name: /^All/ }).click();
  const comment = rsheet.getByRole("textbox", { name: /Comments to the student/ });
  await comment.fill("Reviewed: the wheel spacing is fine now. Nice work.");
  await rsheet.getByTestId("sheet-submit").click();
  await reviewer.getByTestId("confirm-submit").click();
  await expect(rsheet).toHaveAttribute("data-mode", "view", { timeout: 15_000 });
  await expect(reviewer.getByTestId("review-status")).toHaveText("Approved");
  await expect(reviewer.getByTestId("edited-by")).toContainText("Admin Bootstrap");

  // the grader finds out
  await grader.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  await expect(grader.getByTestId("edited-banner")).toContainText("Edited by Admin Bootstrap");
  await expect(grader.getByTestId("review-status")).toHaveText("Approved");
  await grader.goto(`/queue/${demo.tasks.t2.id}`);
  const row = grader.locator(`[data-testid=queue-row][data-student="${student.fullName}"]`);
  await expect(row.getByTestId("review-chip")).toHaveText("Approved");
  await expect(row.getByTestId("edited-chip")).toContainText("Edited by Admin Bootstrap");
  const db = e2eDb();
  const g = db.select().from(grades).where(and(eq(grades.studentId, student.id), eq(grades.taskId, demo.tasks.t2.id), eq(grades.isCurrent, true))).get()!;
  expect(g).toMatchObject({ reviewStatus: "approved", graderId: demo.graders[0].id });
  expect(g.editedBy).not.toBeNull();
});

test("the first admin changes the reviewer: the old reviewer loses the buttons, the new one has them", async ({ browser }) => {
  const student = demo.students[studentIndex];
  const first = await signIn(browser, "admin.bootstrap@example.test");
  await first.goto("/admin/settings");
  const setting = first.getByTestId("reviewer-course").filter({ hasText: "IAS0220" }).first();
  await expect(setting.getByTestId("reviewer-current")).toContainText("Admin Bootstrap");
  expect(e2eDb().select().from(courses).where(eq(courses.id, demo.courseId)).get()?.reviewerUserId).toBeNull();
  // the newest course (listed first) is the one this spec seeded
  const form = first.getByTestId("reviewer-course");
  await form.first().getByLabel("Reviewing admin").selectOption({ label: "Admin Second" });
  await form.first().getByRole("button", { name: "Save" }).click();
  await expect(first.getByTestId("reviewer-current").first()).toContainText("Admin Second");

  const db = e2eDb();
  expect(db.select().from(courses).where(eq(courses.id, demo.courseId)).get()?.reviewerUserId).not.toBeNull();
  await first.goto(`/review/${demo.tasks.t2.id}/${student.id}?review=1&tab=approved`);
  await expect(first.getByTestId("reviewer-readonly")).toContainText("Admin Second");
  await expect(first.getByTestId("review-actions")).toHaveCount(0);
  await expect(first.getByRole("button", { name: "Edit and approve" })).toHaveCount(0);

  const second = await signIn(browser, SECOND_ADMIN);
  await second.goto(`/review/${demo.tasks.t2.id}/${student.id}?review=1&tab=approved`);
  await expect(second.getByTestId("review-actions")).toBeVisible();
  await expect(second.getByRole("button", { name: "Edit and approve" })).toBeVisible();
});

test("keyboard on an opened grade: a approves and moves on; r opens the return dialog; Approve all lists what it will not touch", async ({ browser }) => {
  // the new reviewer (Admin Second, set in the previous test) works through two fresh grades
  gradeForScreens(demo, 9);
  gradeForScreens(demo, 12);
  const db = e2eDb();
  const second = await signIn(browser, SECOND_ADMIN);
  const t2 = demo.tasks.t2.id;
  const a = demo.students[9];
  await second.goto(`/review/${t2}/${a.id}?review=1&tab=to_review&task=${t2}`);
  await expect(second.getByTestId("review-actions")).toBeVisible();
  await second.keyboard.press("r");
  await expect(second.getByTestId("return-dialog")).toBeVisible();
  await second.keyboard.press("Escape");
  await expect(second.getByTestId("return-dialog")).toBeHidden();
  await second.keyboard.press("a");
  await expect
    .poll(() => db.select().from(grades).where(and(eq(grades.studentId, a.id), eq(grades.taskId, t2), eq(grades.isCurrent, true))).get()?.reviewStatus)
    .toBe("approved");
  // …and it moved on to the next grade in the list (or back to the list)
  await expect(second).not.toHaveURL(new RegExp(`/review/${t2}/${a.id}\\?`));

  // Approve all: the dialog counts the plain submitted grades and lists the held ones
  await second.goto(`/admin/review?task=${t2}`);
  await second.getByTestId("approve-all-open").click();
  const dialog = second.getByTestId("approve-all-dialog");
  await expect(dialog.getByTestId("approve-all-count")).toContainText(/\d+ submitted grades? will be approved/);
  await dialog.getByTestId("approve-all-confirm").click();
  await expect(dialog).toBeHidden();
  await second.getByTestId("tab-approved").click();
  await expect(second.locator(`[data-testid=review-row][data-student="${demo.students[12].fullName}"]`)).toBeVisible();
});
