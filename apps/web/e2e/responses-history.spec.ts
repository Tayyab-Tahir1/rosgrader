import { and, eq, ne } from "drizzle-orm";
import { type Browser, expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { allocations, grades, students, submissions } from "@/lib/db/schema";
import { syntheticResponsesXlsx } from "@/lib/history/responses/testing/xlsx";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * S26 on a synthetic course and a synthetic responses sheet (.xlsx): the admin uploads it into Task 1 (dry run, then
 * apply); the grader who graded sees it under My queue → History; a grader with the student allocated now sees it in
 * the review workspace without the comment to the teachers; the admin's task settings show the stored count.
 */
test.describe.configure({ mode: "serial" });

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const TEACHERS_NOTE = "Synthetic note for the teachers only.";

let demo: DemoCourse;
let codes: [string, string];
test.beforeAll(() => {
  demo = seedCourse();
  const db = e2eDb();
  // the demo's codes are longer than 6 digits; the sheet matches 6-digit codes only — give two students fresh ones
  const start = 900_000 + (Date.now() % 40_000) * 2;
  codes = [String(start), String(start + 1)];
  db.update(students).set({ code: codes[0], codeSource: "manual" }).where(eq(students.id, demo.students[0].id)).run();
  db.update(students).set({ code: codes[1], codeSource: "manual" }).where(eq(students.id, demo.students[1].id)).run();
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

async function sheet(): Promise<Buffer> {
  return Buffer.from(
    await syntheticResponsesXlsx([
      {
        at: "05/03/2026 14:30:05",
        email: "grader.alpha@example.test",
        graderCode: "900001",
        studentCode: codes[0],
        answers: ["Yes", "Yes", "No"],
        commentStudent: "Synthetic comment to the student.",
        commentTeachers: TEACHERS_NOTE,
        grade: 72.5,
      },
      { at: "06/03/2026 09:00:00", email: "someone.unknown@example.test", graderCode: "777777", studentCode: codes[1], answers: ["Yes", "No", "No"], grade: 55 },
      { at: "06/03/2026 10:00:00", email: "grader.alpha@example.test", graderCode: "900001", studentCode: "199999", answers: ["No", "No", "No"], grade: 10 },
    ]),
  );
}

test("1. admin uploads a responses sheet: dry run lists the counts, apply stores it, re-apply changes nothing", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/import-export");
  const section = admin.getByRole("region", { name: /Import a responses sheet/ });
  await section.getByRole("combobox", { name: "Task" }).selectOption({ label: "Task 1" });
  await section.locator('input[type="file"]').setInputFiles({ name: "Task 1 responses.xlsx", mimeType: XLSX, buffer: await sheet() });
  await section.getByRole("button", { name: "Dry run" }).click();
  const summary = section.getByTestId("responses-summary");
  await expect(summary).toContainText("Dry run — nothing was written.");
  await expect(summary).toContainText("2 matched · 1 unmatched student · 1 unmatched grader");
  // S26b: "This is…" links the unknown sheet email to a person; the dry run runs again and matches it
  await section.getByRole("combobox", { name: "This is… someone.unknown@example.test" }).selectOption({ label: "Grader Charlie" });
  await section.getByRole("button", { name: "Link someone.unknown@example.test" }).click();
  await expect(summary).toContainText("2 matched · 1 unmatched student · 0 unmatched grader");
  await section.getByRole("button", { name: "Apply" }).click();
  await expect(summary).toContainText("Applied: 2 new, 0 updated, 0 unchanged, 0 removed.");

  await section.getByRole("button", { name: "Dry run" }).click();
  await expect(summary).toContainText("0 to add, 0 to update, 2 unchanged, 0 to remove");

  await admin.goto(`/admin/tasks/${demo.tasks.t1.id}/settings`);
  const panel = admin.getByTestId("past-grading");
  await expect(panel).toContainText("2 past gradings stored for this task.");
  await expect(panel).toContainText("Connect Google to read past grading");
  await expect(panel.getByRole("button", { name: "Sync now" })).toBeDisabled(); // no sheet linked in this course

  await admin.goto("/admin/import-export");
  const links = admin.getByTestId("grader-links");
  await expect(links).toContainText("someone.unknown@example.test→ Grader Charlie");
  await links.getByRole("button", { name: "Remove link someone.unknown@example.test" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Link removed." })).toBeVisible();
  await expect(admin.getByTestId("grader-links")).toHaveCount(0);
});

test("2. the grader who graded sees it under My queue → History", async ({ browser }) => {
  const alpha = await signIn(browser, "grader.alpha@example.test");
  await alpha.goto("/queue");
  const history = alpha.getByTestId("past-gradings");
  await expect(history).toContainText("History · My past grading");
  await expect(history).toContainText(`${demo.students[0].fullName} · Task 1 · by Grader Alpha`);
  await expect(history).toContainText("72.50 points");
  await expect(history).not.toContainText(TEACHERS_NOTE);
});

test("2b. an imported grading counts as graded in the holder's queue and the overview; a resubmission makes it to do again", async ({ browser }) => {
  const db = e2eDb();
  const t1 = demo.tasks.t1.id;
  const student = demo.students[0];
  let held = db.select({ graderId: allocations.graderId }).from(allocations).where(and(eq(allocations.taskId, t1), eq(allocations.studentId, student.id))).get();
  if (!held) {
    db.insert(allocations).values({ taskId: t1, studentId: student.id, graderId: demo.graders[0].id, assignedAt: new Date() }).run();
    held = { graderId: demo.graders[0].id };
  }
  // the demo grades all of Task 1 in the app: without that grade the import is what counts (restored at the end)
  db.update(grades).set({ isCurrent: false }).where(and(eq(grades.taskId, t1), eq(grades.studentId, student.id))).run();
  // submitted before the sheet's grading (5 March), so the import completes it
  const before = new Date("2026-03-01T10:00:00Z");
  db.update(submissions).set({ timemodified: before }).where(and(eq(submissions.taskId, t1), eq(submissions.studentId, student.id))).run();
  const holder = [demo.admin, ...demo.graders].find((g) => g.id === held!.graderId)!;
  const page = await signIn(browser, holder.email);
  await page.goto(`/queue/${t1}`);
  const row = page.getByTestId("queue-row").filter({ hasText: student.fullName });
  await expect(row.getByTestId("imported-chip")).toContainText("72.5 · imported");
  await expect(row.getByTestId("imported-chip")).toHaveAttribute("title", /Graded on the responses sheet by Grader Alpha on .* — not an app grade/);

  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/overview");
  await expect(admin.getByTestId("imported-sheet").first()).toBeVisible();

  // a resubmission after the imported grade: to do again
  db.update(submissions).set({ timemodified: new Date("2026-03-20T10:00:00Z") }).where(and(eq(submissions.taskId, t1), eq(submissions.studentId, student.id))).run();
  await page.reload();
  await expect(row.getByTestId("resubmitted-chip")).toBeVisible();
  await expect(row.getByTestId("imported-chip")).toHaveCount(0);
  db.update(submissions).set({ timemodified: before }).where(and(eq(submissions.taskId, t1), eq(submissions.studentId, student.id))).run();

  // an app grade wins over the import
  db.update(grades).set({ isCurrent: true }).where(and(eq(grades.taskId, t1), eq(grades.studentId, student.id))).run();
  await page.reload();
  await expect(row.getByTestId("imported-chip")).toHaveCount(0);
  await expect(row.getByTestId("resubmitted-chip")).toHaveCount(0);
});

test("3. a grader with the student allocated now sees it while reviewing; the admin also sees the teachers' note", async ({ browser }) => {
  const db = e2eDb();
  const alloc = db
    .select({ taskId: allocations.taskId, graderId: allocations.graderId })
    .from(allocations)
    .where(and(eq(allocations.studentId, demo.students[0].id), ne(allocations.taskId, demo.tasks.t1.id)))
    .get() ?? db.select({ taskId: allocations.taskId, graderId: allocations.graderId }).from(allocations).where(eq(allocations.studentId, demo.students[0].id)).get();
  expect(alloc).toBeTruthy();
  const grader = demo.graders.find((g) => g.id === alloc!.graderId)!;
  const page = await signIn(browser, grader.email);
  await page.goto(`/review/${alloc!.taskId}/${demo.students[0].id}?view=1`);
  // a grader who graded this student before (the import counts) is asked first
  const openAnyway = page.getByRole("button", { name: "Open anyway" });
  const past = page.getByTestId("past-gradings");
  await expect(past.or(openAnyway)).toBeVisible();
  if (await openAnyway.isVisible()) await openAnyway.click();
  await expect(past).toContainText("72.50 points");
  await expect(past).toContainText("Imported (responses sheet)");
  await expect(past).toContainText("To the student: Synthetic comment to the student.");
  await expect(past).not.toContainText(TEACHERS_NOTE);

  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/review/${alloc!.taskId}/${demo.students[0].id}?view=1`);
  await expect(admin.getByTestId("past-grading-teachers")).toContainText(TEACHERS_NOTE);
});

test("4. the admin clears the task's imported gradings after typing its title", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/tasks/${demo.tasks.t1.id}/settings`);
  const clear = admin.getByTestId("clear-past-grading");
  await clear.getByText("Clear imported gradings for this task").click();
  await clear.getByLabel("Type Task 1 to confirm").fill("Task one");
  await clear.getByRole("button", { name: "Clear imported gradings" }).click();
  await expect(admin.getByRole("alert").filter({ hasText: "Type the task's title exactly to confirm. Nothing was removed." })).toBeVisible();
  await clear.getByLabel("Type Task 1 to confirm").fill("Task 1");
  await clear.getByRole("button", { name: "Clear imported gradings" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Removed 2 imported gradings." })).toBeVisible();
  await admin.reload();
  await expect(admin.getByTestId("past-grading")).toContainText("0 past gradings stored for this task.");
});
