import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { confirmRotation } from "@/lib/allocation/drops";
import { makeAllocation } from "@/lib/allocation/testing/synthetic";
import { grades, students } from "@/lib/db/schema";
import { assignFixtureRubric } from "@/lib/grades/testing/rubric";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * S44 on a synthetic course and the synthetic Task 3.2 form, whose Student item is a dropdown of codes: a student the
 * list lacks is graded with the code on their record, and a student with no code gets one typed by the grader.
 */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
let t32: number;
test.beforeAll(() => {
  demo = seedCourse();
  const db = e2eDb();
  t32 = demo.tasks.t32.id;
  assignFixtureRubric(db, { id: demo.admin.id, role: "admin" }, t32, "task-3.2");
  // Students 01 and 03: submitted Task 3.2, never graded by Alpha before (no rotation warning)
  for (const s of [demo.students[0], demo.students[2]]) {
    makeAllocation(db, t32, s.id, demo.graders[0].id);
    // S46: Alpha also holds these students on an earlier task (not graded yet): the rotation check is answered here
    confirmRotation(db, { id: demo.graders[0].id, role: "grader" }, t32, s.id);
  }
});

test.afterEach(closeContexts);

/** A six-digit code that isn't on the form's list, freed from any earlier attempt's student. */
function setCode(studentId: number, code: string | null, free: string) {
  const db = e2eDb();
  db.update(students).set({ code: null, codeSource: null }).where(eq(students.code, free)).run();
  db.update(students).set({ code, codeSource: code ? "manual" : null }).where(eq(students.id, studentId)).run();
}

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

/** Answer every question the "Needs you" tab still lists (its first option) and the comment to the student. */
async function answerNeedsYou(sheet: Locator) {
  await sheet.getByRole("tab", { name: /Needs you/ }).click();
  const panel = sheet.getByRole("tabpanel");
  const open = panel.getByRole("radiogroup").filter({ hasNot: sheet.page().locator(':checked, [aria-checked="true"]') });
  for (let i = 0; i < 40 && (await open.count()) > 0; i++) {
    const group = open.first();
    // centred, so the sticky submit footer does not cover it; the visible option label takes the click
    await group.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await group.getByTitle("Key 1").click();
  }
  const comment = panel.getByRole("textbox", { name: /Comments to the student/ });
  if ((await comment.count()) > 0 && !(await comment.inputValue())) await comment.fill("Good work.");
}

async function submit(page: Page, sheet: Locator) {
  await expect(sheet.getByTestId("sheet-submit")).toBeEnabled();
  await sheet.getByTestId("sheet-submit").click();
  await page.getByTestId("submit-summary").getByTestId("confirm-submit").click();
  await expect(sheet).toHaveAttribute("data-mode", "view", { timeout: 15_000 });
}

const filed = (studentId: number) =>
  Object.values((e2eDb().select().from(grades).where(and(eq(grades.taskId, t32), eq(grades.studentId, studentId), eq(grades.isCurrent, true))).get()?.answers ?? {}) as Record<string, unknown>);

test("a code the form's list lacks is the student's own: the grader submits with it", async ({ browser }) => {
  const student = demo.students[0];
  setCode(student.id, "999993", "999993");
  const page = await signIn(browser, "grader.alpha@example.test");
  await page.goto(`/review/${t32}/${student.id}`);
  const sheet = page.getByTestId("grading-sheet");
  await expect(sheet).toBeVisible({ timeout: 45_000 });
  await sheet.getByRole("tab", { name: /^All/ }).click();
  await expect(sheet.getByTestId("student-code-input")).toHaveValue("999993");
  await expect(sheet.getByTestId("student-code-note")).toContainText("From the student's record — not on the form's list, which is fine.");

  await answerNeedsYou(sheet);
  await submit(page, sheet);
  expect(filed(student.id)).toContain("999993");
});

test("a student with no code on record: Moodle is asked, then the grader types it and submits", async ({ browser }) => {
  const student = demo.students[2];
  setCode(student.id, null, "999992");
  const page = await signIn(browser, "grader.alpha@example.test");
  await page.goto(`/review/${t32}/${student.id}`);
  await expect(page.getByTestId("no-code-notice")).toContainText("No student code on record — type it in the sheet's Student field, or use Get from Moodle there");
  const sheet = page.getByTestId("grading-sheet");
  await sheet.getByRole("tab", { name: /^All/ }).click();
  await expect(sheet.getByTestId("student-code-note")).toContainText("No code on record for this student — type it.");

  // this course has no Moodle connection and no ias0220_<code> file: the grader is told, and types it
  await sheet.getByTestId("student-code-moodle").click();
  await expect(sheet.getByTestId("student-code-lookup-note")).toContainText("Type it in the Student field.");
  await sheet.getByTestId("student-code-input").fill("99999");
  await expect(sheet.getByTestId("student-code-note")).toContainText("A student code is six digits.");
  await sheet.getByTestId("student-code-input").fill("999992");
  await expect(sheet.getByTestId("student-code-note")).toContainText("Typed by you (no code on record).");

  await answerNeedsYou(sheet);
  await submit(page, sheet);
  expect(filed(student.id)).toContain("999992");
  // the student's record is left as it is
  expect(e2eDb().select({ code: students.code }).from(students).where(eq(students.id, student.id)).get()?.code).toBeNull();
});
