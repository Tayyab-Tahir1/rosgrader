import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { allocations, grades, rubricVersions, users } from "@/lib/db/schema";
import { unitsOf } from "@/lib/rubrics/model";
import { assignToTask, editRubric, getTaskRubricVersionId, getVersion, publishVersion } from "@/lib/rubrics/repo";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, gradeForScreens, prepareReview, seedCourse } from "./support/seed";

/**
 * S51: two Task 2 grades were given with sheet v1, then the admin published v2 and put it in use. The reviewer keeps
 * one on v1 ("Approve on v1") and returns the other for a regrade, which the grader then does on v2.
 */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
let v1: number;
let v2: number;
let rubricId: number;
/** Two Task 2 students allocated to a grader and not graded yet (indexes into demo.students). */
let picked: number[];

test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
  const db = e2eDb();
  const graded = new Set(db.select({ id: grades.studentId }).from(grades).where(eq(grades.taskId, demo.tasks.t2.id)).all().map((g) => g.id));
  const allocated = new Set(db.select({ id: allocations.studentId }).from(allocations).where(eq(allocations.taskId, demo.tasks.t2.id)).all().map((a) => a.id));
  picked = demo.students.map((s, i) => [s.id, i] as const).filter(([id]) => allocated.has(id) && !graded.has(id)).slice(0, 2).map(([, i]) => i);
  for (const i of picked) gradeForScreens(demo, i);
  const admin = { id: demo.admin.id, role: "admin" as const };
  v1 = getTaskRubricVersionId(db, demo.tasks.t2.id)!;
  rubricId = db.select().from(rubricVersions).where(eq(rubricVersions.id, v1)).get()!.rubricId;
  v2 = editRubric(db, admin, rubricId).versionId;
  publishVersion(db, admin, v2);
  assignToTask(db, admin, v2, demo.tasks.t2.id);
});

test.afterEach(closeContexts);

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

const gradeOf = (studentId: number) =>
  e2eDb()
    .select()
    .from(grades)
    .where(and(eq(grades.taskId, demo.tasks.t2.id), eq(grades.studentId, studentId), eq(grades.isCurrent, true)))
    .get()!;
const graderEmail = (studentId: number) => e2eDb().select({ email: users.email }).from(users).where(eq(users.id, gradeOf(studentId).graderId)).get()!.email;

test("the reviewer approves a grade on its older sheet version: it stays on v1 and is settled", async ({ browser }) => {
  expect(picked).toHaveLength(2);
  const student = demo.students[picked[0]];
  const reviewer = await signIn(browser, "admin.bootstrap@example.test");
  await reviewer.goto(`/review/${demo.tasks.t2.id}/${student.id}?review=1&tab=to_review`);
  await expect(reviewer.getByTestId("older-sheet-notice")).toContainText("“Approve on v1” keeps it on v1");
  await reviewer.getByTestId("approve-button").filter({ hasText: "Approve on v1" }).click();
  await expect.poll(() => gradeOf(student.id).olderSheet).toBe("accepted");
  expect(gradeOf(student.id)).toMatchObject({ rubricVersionId: v1, reviewStatus: "approved" });
  await reviewer.goto(`/review/${demo.tasks.t2.id}/${student.id}?review=1&tab=approved`);
  await expect(reviewer.getByTestId("older-sheet-notice")).toContainText("the reviewer accepted it on v1");
});

test("the reviewer returns the other for a regrade; the grader regrades it on v2", async ({ browser }) => {
  const student = demo.students[picked[1]];
  const email = graderEmail(student.id);
  const reviewer = await signIn(browser, "admin.bootstrap@example.test");
  await reviewer.goto(`/review/${demo.tasks.t2.id}/${student.id}?review=1&tab=to_review`);
  await reviewer.getByTestId("return-button").click();
  const dialog = reviewer.getByTestId("return-dialog");
  await expect(dialog.getByTestId("return-regrade")).toContainText("Regrade with the current sheet (v2)");
  await dialog.getByTestId("confirm-return").click();
  await expect.poll(() => gradeOf(student.id).olderSheet).toBe("regrade");

  const grader = await signIn(browser, email);
  await grader.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  await expect(grader.getByTestId("returned-banner")).toContainText("Regrade with the current grading sheet (v2).");
  await expect(grader.getByTestId("older-sheet-notice")).toContainText("Returned to be regraded with the current sheet (v2)");
  await grader.getByRole("button", { name: "Edit & resubmit" }).click();
  await grader.getByRole("dialog").getByRole("button", { name: "Edit & resubmit" }).click();
  await grader.getByTestId("grading-sheet").getByTestId("sheet-submit").click();
  await grader.getByTestId("confirm-submit").click();
  await expect.poll(() => gradeOf(student.id).rubricVersionId, { timeout: 15_000 }).toBe(v2);
  expect(gradeOf(student.id)).toMatchObject({ olderSheet: null, reviewStatus: "submitted" });
});

test("the admin fixes a typo in v1 itself: same version, the accepted grade keeps its score", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/rubrics/${rubricId}/edit?v=${v1}`);
  await admin.getByTestId("fix-wording").click();
  await expect(admin).toHaveURL(new RegExp(`/admin/rubrics/${rubricId}/wording\\?v=${v1}`));
  const actor = { id: demo.admin.id, role: "admin" as const };
  const before = getVersion(e2eDb(), actor, v1);
  const question = unitsOf(before).find((u) => u.kind === "single_choice" && !u.role)!;
  const field = admin.getByRole("textbox", { name: "Question" }).and(admin.locator(`[value="${question.title.replace(/"/g, '\\"')}"]`)).first();
  await field.fill(`${question.title} (typo fixed)`);
  await expect(admin.getByTestId("wording-save")).toBeEnabled();
  await admin.getByTestId("wording-save").click();
  await expect(admin.getByTestId("wording-result")).toContainText("Saved 1 wording fix");
  const after = getVersion(e2eDb(), actor, v1);
  expect(after.version).toBe(before.version);
  expect(unitsOf(after).find((u) => u.key === question.key)?.title).toBe(`${question.title} (typo fixed)`);
  expect(gradeOf(demo.students[picked[0]].id)).toMatchObject({ rubricVersionId: v1, olderSheet: "accepted" });
});
