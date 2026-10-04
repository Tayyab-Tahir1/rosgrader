import { writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { makeUser } from "@/lib/allocation/testing/synthetic";
import { courses, grades, publishLog, tasks, users } from "@/lib/db/schema";
import { addAdjustment } from "@/lib/grades/adjustments";
import { closeContexts, newContext } from "./support/contexts";
import { connectMoodle, disconnectMoodle, e2eDb, gradeForScreens, prepareReview, seedCourse } from "./support/seed";

/**
 * S9: a grader's Submit goes to the reviewing admin, who approves, returns or edits it. Runs in safe mode (the
 * whole suite does), so these are test grades and Publish is a dry run.
 */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
let studentIndex: number;
const SECOND_ADMIN = "admin.second@example.test";
let admins: number[] = [];

test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
  const db = e2eDb();
  // a second admin who joined after the bootstrap admin (the first admin = the reviewer by default)
  const boot = db.select().from(users).where(eq(users.id, demo.admin.id)).get()!;
  const bravo = makeUser(db, "admin", "Admin Second", SECOND_ADMIN, new Date((boot.adminSince ?? boot.createdAt).getTime() + 1));
  db.update(users).set({ graderCode: "900777" }).where(eq(users.id, bravo.id)).run();
  // Publish reads the assignment through the admin's own Moodle access (the Moodle itself is faked in the app)
  admins = [demo.admin.id, bravo.id];
  admins.forEach(connectMoodle);
  db.update(tasks).set({ assignId: 7_100_000 + demo.tasks.t2.id }).where(eq(tasks.id, demo.tasks.t2.id)).run();
  // the synthetic Task 2 sheet is worth more than the fake Moodle's default maximum of 10
  writeFileSync(path.join(process.env.E2E_DATA_DIR!, "e2e-publish-max.json"), "100");
  // Student 01 is Grader Alpha's, to do on Task 2 and never opened
  studentIndex = 0;
});

test.afterEach(closeContexts);
test.afterAll(() => disconnectMoodle(admins));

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

test("Publish: only the approved grade is ready; admin B sees it read-only; the reviewer's Dry run works in safe mode", async ({ browser }) => {
  const student = demo.students[studentIndex];
  const t2 = demo.tasks.t2.id;
  const bravo = await signIn(browser, SECOND_ADMIN);
  await bravo.goto(`/admin/tasks/${t2}/publish`);
  await expect(bravo.getByTestId("publish-reviewer-only")).toContainText("Only Admin Bootstrap can publish");
  await expect(bravo.getByTestId("publish-dry-run")).toBeDisabled();
  const bRow = bravo.locator(`[data-testid=publish-row][data-student="${student.fullName}"]`);
  await expect(bRow.getByTestId("publish-status")).toContainText("Ready");

  const reviewer = await signIn(browser, "admin.bootstrap@example.test");
  await reviewer.goto(`/admin/tasks/${t2}/publish`);
  await expect(reviewer.getByTestId("publish-reviewer-only")).toHaveCount(0);
  await expect(reviewer.getByTestId("publish-dry-run-note")).toContainText("Dry run");
  await expect(reviewer.locator(`[data-testid=publish-row][data-student="${student.fullName}"]`).getByTestId("publish-status")).toContainText("Ready");
  // every other graded student of Task 2 is still waiting for review
  await expect(reviewer.getByTestId("publish-summary")).toContainText("1 ready");
  await expect(reviewer.getByTestId("publish-summary")).toContainText(/\d+ awaiting review/);
  await reviewer.getByTestId("publish-dry-run").click();
  await expect(reviewer.getByTestId("publish-result")).toContainText("Dry run: 1 grade recorded");
  const logs = e2eDb().select().from(publishLog).where(eq(publishLog.taskId, t2)).all();
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ dryRun: true, status: "dry_run", studentId: student.id });

  // an adjustment by admin B after approval makes it "changed after approval": not ready any more
  await bravo.goto(`/admin/tasks/${t2}/grades`);
  await bravo.getByRole("button", { name: `Adjust points for ${student.fullName}` }).click();
  const dialog = bravo.getByTestId("adjust-dialog");
  await dialog.getByLabel(/Points/).fill("-1");
  await dialog.getByLabel("Reason").fill("style: unused imports");
  await dialog.getByRole("button", { name: "Add adjustment" }).click();
  await expect(dialog).toBeHidden();
  await reviewer.goto(`/admin/tasks/${t2}/publish`);
  await expect(reviewer.locator(`[data-testid=publish-row][data-student="${student.fullName}"]`).getByTestId("publish-status")).toContainText("Changed after approval");
  await reviewer.goto(`/admin/review?tab=changed&task=${t2}`);
  await expect(reviewer.locator(`[data-testid=review-row][data-student="${student.fullName}"]`)).toBeVisible();
  // the reviewer approves it again and it is ready once more
  await reviewer.locator(`[data-testid=review-row][data-student="${student.fullName}"]`).getByRole("link", { name: student.fullName }).click();
  const reviewedAt = () => e2eDb().select().from(grades).where(and(eq(grades.studentId, student.id), eq(grades.taskId, t2), eq(grades.isCurrent, true))).get()!.reviewedAt?.getTime();
  const stampedBefore = reviewedAt();
  await reviewer.getByTestId("approve-button").click();
  // wait for the approve to land (and the page to move on) before opening Publish: under load the page rendered the
  // old state first (CI run 37216004775), and a navigation can cancel the action before it is sent
  await expect.poll(reviewedAt).not.toBe(stampedBefore);
  await expect(reviewer).not.toHaveURL(new RegExp(`/review/${t2}/${student.id}\\?`));
  await reviewer.goto(`/admin/tasks/${t2}/publish`);
  await expect(reviewer.locator(`[data-testid=publish-row][data-student="${student.fullName}"]`).getByTestId("publish-status")).toContainText("Ready");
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

test("direct action POSTs by another admin and by a grader are refused, whatever the page showed", async ({ browser }) => {
  const t2 = demo.tasks.t2.id;
  gradeForScreens(demo, 15);
  gradeForScreens(demo, 18);
  gradeForScreens(demo, 21);
  const db = e2eDb();
  const current = (i: number) => db.select().from(grades).where(and(eq(grades.studentId, demo.students[i].id), eq(grades.taskId, t2), eq(grades.isCurrent, true))).get()!;
  const isAction = (r: { method(): string; headers(): Record<string, string> }) => r.method() === "POST" && Boolean(r.headers()["next-action"]);

  // Admin Second is the reviewer (set earlier): capture the real Approve and Return requests of their page…
  const reviewer = await signIn(browser, SECOND_ADMIN);
  await reviewer.goto(`/review/${t2}/${demo.students[15].id}?review=1&tab=to_review&task=${t2}`);
  const approveSent = reviewer.waitForRequest(isAction);
  await reviewer.getByTestId("approve-button").click();
  const approve = await approveSent;
  await expect.poll(() => current(15).reviewStatus).toBe("approved");
  await reviewer.goto(`/review/${t2}/${demo.students[18].id}?review=1&tab=to_review&task=${t2}`);
  await reviewer.getByTestId("return-button").click();
  await reviewer.getByLabel("Note for the grader").fill("Looks off — please re-check.");
  const returnSent = reviewer.waitForRequest(isAction);
  await reviewer.getByTestId("confirm-return").click();
  const ret = await returnSent;
  await expect.poll(() => current(18).reviewStatus).toBe("returned");

  // …and replay them, aimed at a third grade, as the first admin (no longer the reviewer) and as a grader
  const target = current(21).id;
  for (const email of ["admin.bootstrap@example.test", "grader.alpha@example.test"]) {
    const page = await signIn(browser, email);
    for (const [req, body] of [[approve, [target, 1, "x"]], [ret, [target, "sneaky note"]]] as const) {
      const res = await page.request.post(req.url(), {
        headers: { "next-action": req.headers()["next-action"], "content-type": req.headers()["content-type"], accept: "text/x-component" },
        data: JSON.stringify(body),
      });
      expect(await res.text(), `${email} must be refused`).toMatch(/Only Admin Second reviews|Admin role required/);
    }
  }
  expect(current(21)).toMatchObject({ reviewStatus: "submitted", reviewNote: null });
});

test("Approve stamps what the reviewer saw: an adjustment by another admin after opening refuses the click", async ({ browser }) => {
  const t2 = demo.tasks.t2.id;
  gradeForScreens(demo, 17);
  const db = e2eDb();
  const student = demo.students[17];
  const status = () => db.select().from(grades).where(and(eq(grades.studentId, student.id), eq(grades.taskId, t2), eq(grades.isCurrent, true))).get()!.reviewStatus;
  const reviewer = await signIn(browser, SECOND_ADMIN);
  await reviewer.goto(`/review/${t2}/${student.id}?review=1&tab=to_review&task=${t2}`);
  await expect(reviewer.getByTestId("review-actions")).toBeVisible();
  // meanwhile another admin adjusts the score
  addAdjustment(db, { id: demo.admin.id, role: "admin" }, t2, student.id, -1, "style: unused imports");
  await reviewer.getByTestId("approve-button").click();
  await expect(reviewer.getByTestId("review-error")).toContainText("changed since you opened it");
  expect(status()).toBe("submitted");
  // after a reload the reviewer sees the new score and can approve
  await reviewer.reload();
  await reviewer.getByTestId("approve-button").click();
  await expect.poll(status).toBe("approved");
});

test("safe mode: a real grade can be read but not approved, returned or edited — 'Real grades are reviewed in live mode.'", async ({ browser }) => {
  const t1 = demo.tasks.t1.id; // Task 1 holds real (non-test) grades from the demo seed
  const student = demo.students[2];
  const reviewer = await signIn(browser, SECOND_ADMIN);
  await reviewer.goto(`/review/${t1}/${student.id}?review=1`);
  await expect(reviewer.getByTestId("review-blocked")).toHaveText("Real grades are reviewed in live mode.");
  await expect(reviewer.getByTestId("approve-button")).toBeDisabled();
  await expect(reviewer.getByTestId("return-button")).toBeDisabled();
  await expect(reviewer.getByRole("button", { name: "Edit and approve" })).toHaveCount(0);
  const stored = e2eDb().select().from(grades).where(and(eq(grades.studentId, student.id), eq(grades.taskId, t1), eq(grades.isCurrent, true))).get()!;
  expect(stored).toMatchObject({ isTest: false, reviewStatus: "submitted" });
});
