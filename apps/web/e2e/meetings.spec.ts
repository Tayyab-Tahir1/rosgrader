import { type Browser, expect, type Page, test } from "@playwright/test";
import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { courseStudents, meetings, moodleGroupMembers, moodleGroups } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * S45 on a synthetic course: the Moodle groups "Grader Alpha" (students 01–04, plus a student who is also a teacher)
 * and "Grader Bravo" (05–06). A TA sees their own group, logs meetings with comments, a score and an attachment,
 * and emails students through mailto: links; an admin re-maps a group, filters all meetings and exports them.
 */
test.describe.configure({ mode: "serial" });

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082", "hex");

let demo: DemoCourse;
let alphaGroup: number;
test.beforeAll(() => {
  demo = seedCourse();
  const db = e2eDb();
  const now = new Date();
  const group = (moodleGroupId: number, name: string, graderId: number) =>
    db.insert(moodleGroups).values({ courseId: demo.courseId, moodleGroupId, name, graderId, mappedBy: "name", updatedAt: now }).returning().get().id;
  alphaGroup = group(demo.courseId * 10 + 1, "Grader Alpha", demo.graders[0].id);
  const bravoGroup = group(demo.courseId * 10 + 2, "Grader Bravo", demo.graders[1].id);
  const member = (groupId: number, i: number) => {
    const s = demo.students[i];
    db.insert(moodleGroupMembers).values({ groupId, moodleUserId: s.moodleUserId!, kind: "student", studentId: s.id, email: s.email, fullName: s.fullName }).run();
  };
  [0, 1, 2, 3].forEach((i) => member(alphaGroup, i));
  [4, 5].forEach((i) => member(bravoGroup, i));
  // Student 07 is also a teacher in Moodle: in the group, never on the meeting list
  const both = demo.students[6];
  db.insert(moodleGroupMembers).values({ groupId: alphaGroup, moodleUserId: both.moodleUserId!, kind: "teacher", studentId: both.id, email: both.email, fullName: both.fullName }).run();
  db.update(courseStudents).set({ moodleRoles: ["student", "teacher"] }).where(eq(courseStudents.studentId, both.id)).run();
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

test("a TA finds Meetings in the side menu and sees only their own group's students", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  await page.getByRole("link", { name: "Meetings" }).first().click();
  await expect(page).toHaveURL(/\/meetings$/);
  const table = page.getByRole("table", { name: "Students" });
  await expect(table.getByRole("row")).toHaveCount(5);
  for (const n of ["01", "02", "03", "04"]) await expect(table).toContainText(`Student ${n}`);
  await expect(table).not.toContainText("Student 05");
  await expect(table).not.toContainText("Student 07");
  const s1 = demo.students[0];
  await expect(page.getByRole("link", { name: "Email Student 01" })).toHaveAttribute(
    "href",
    `mailto:${encodeURIComponent(s1.email!)}?subject=TA%20meeting%20%E2%80%94%20IAS0220&body=Hi%20Student%2C%0A%0A`,
  );
  await expect(page.getByTestId("email-all")).toHaveAttribute("href", /^mailto:\?bcc=student\.\d+%40students\.example\.test,/);
  // another TA's student is refused
  await page.goto(`/meetings/${demo.students[4].id}`);
  await expect(page.getByRole("heading", { name: "This student is not in your group" })).toBeVisible();
});

test("a TA logs an attended meeting with two comments, a score and a screenshot, then an absence", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  const s1 = demo.students[0];
  await page.goto("/meetings");
  await page.getByRole("link", { name: "Log a meeting with Student 01" }).click();
  const form = page.getByTestId("meeting-form");
  await expect(form).toBeVisible({ timeout: 45_000 });
  await form.getByLabel("Task").selectOption({ label: "Task 2" });
  await expect(form.getByTestId("score-field")).toHaveCount(0);
  await form.getByText("Attended", { exact: true }).click();
  await expect(form.getByText("How would you rate the student this week?")).toBeVisible();
  await form.getByText("7", { exact: true }).click();
  await form.getByRole("textbox", { name: "Comment 1" }).fill("Went through the launch file.");
  await form.getByRole("button", { name: "Add comment" }).click();
  await form.getByRole("textbox", { name: "Comment 2" }).fill("Next: write the tests.");
  await form.getByTestId("meeting-file-input").setInputFiles({ name: "screen.png", mimeType: "image/png", buffer: PNG });
  await form.getByRole("button", { name: "Save meeting" }).click();
  await expect(page.getByTestId("meeting-status")).toHaveText("Meeting saved.");
  const entry = page.getByTestId("meeting-entry").first();
  await expect(entry).toContainText("Attended");
  await expect(entry).toContainText("Task 2");
  await expect(entry).toContainText("7/10");
  await expect(entry).toContainText("Went through the launch file.");
  await expect(entry).toContainText("Next: write the tests.");
  const link = entry.getByRole("link", { name: /screen\.png/ });
  const file = await page.request.get((await link.getAttribute("href"))!);
  expect(file.headers()["content-type"]).toBe("image/png");
  expect(file.headers()["x-content-type-options"]).toBe("nosniff");
  expect(file.headers()["content-disposition"]).toMatch(/^inline; filename="screen\.png"/);

  await page.getByRole("button", { name: "Log a meeting" }).click();
  await form.getByText("Absent", { exact: true }).click();
  await expect(form.getByTestId("score-field")).toHaveCount(0);
  await form.getByRole("textbox", { name: "Comment 1" }).fill("Did not come; emailed.");
  await form.getByRole("button", { name: "Save meeting" }).click();
  await expect(page.getByTestId("meeting-entry")).toHaveCount(2);
  const saved = e2eDb().select().from(meetings).where(eq(meetings.studentId, s1.id)).all();
  expect(saved.map((m) => [m.attended, m.score]).sort()).toEqual([
    [false, null],
    [true, 7],
  ]);

  // the list shows the last meeting, and Email absentees offers today's absence
  await page.goto("/meetings");
  await expect(page.getByRole("row", { name: /Student 01/ })).toContainText("Absent");
  await page.getByTestId("email-absentees").click();
  await expect(page.getByRole("menuitem").first()).toHaveAttribute("href", `mailto:?bcc=${encodeURIComponent(s1.email!)}&subject=TA%20meeting%20%E2%80%94%20IAS0220`);
});

test("another TA sees the history but can't change it; an admin maps groups, filters and exports", async ({ browser }) => {
  const bravo = await signIn(browser, "grader.bravo@example.test");
  // the admin moves Grader Alpha's group to Bravo
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/meetings/groups");
  await admin.getByLabel("TA of Grader Alpha").selectOption({ label: "Grader Bravo" });
  await admin.getByRole("row", { name: /Grader Alpha/ }).getByRole("button", { name: "Save" }).click();
  await expect(admin.getByRole("row", { name: /Grader Alpha/ })).toContainText("set by an admin");
  expect(e2eDb().select().from(moodleGroups).where(eq(moodleGroups.id, alphaGroup)).get()?.graderId).toBe(demo.graders[1].id);

  await bravo.goto(`/meetings/${demo.students[0].id}`);
  await expect(bravo.getByTestId("meeting-entry")).toHaveCount(2);
  await expect(bravo.getByTestId("meeting-entry").first()).toContainText("by Grader Alpha");
  await expect(bravo.getByRole("button", { name: /^Edit the meeting/ })).toHaveCount(0);

  await admin.goto("/meetings/all");
  await expect(admin.getByRole("table", { name: "TAs" })).toContainText("Grader Alpha");
  await admin.getByLabel("Attendance").selectOption("no");
  await admin.getByRole("button", { name: "Apply" }).click();
  await expect(admin).toHaveURL(/attended=no/);
  await expect(admin.getByRole("table", { name: "Meetings" }).getByRole("row")).toHaveCount(2);
  const download = admin.waitForEvent("download");
  await admin.getByTestId("export-meetings").click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^TA_meetings_.*\.xlsx$/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile((await file.path())!);
  expect(wb.worksheets.map((w) => w.name)).toEqual(["Meetings", "Students", "TAs"]);
  const sheet = wb.getWorksheet("Meetings")!;
  expect(sheet.rowCount).toBe(2);
  expect(sheet.getRow(2).getCell(3).value).toBe("Grader Alpha");
  expect(sheet.getRow(2).getCell(10).value).toBe("No");
  expect(sheet.getRow(2).getCell(12).value).toBe("Did not come; emailed.");
});
