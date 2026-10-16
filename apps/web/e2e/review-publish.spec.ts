import { type Browser, expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { courses, meetings, publishLog, tasks } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { approveTaskGrades, connectMoodle, disconnectMoodle, e2eDb, seedCourse } from "./support/seed";

/**
 * S46: approved grades go to Moodle from Review → Publish. The reviewer ticks who is sent, sees each student's TA
 * meeting (non-attendees flagged red), and can hold everyone without an attended meeting or below a minimum rating.
 * Safe mode (the whole suite): Publish is a Dry run, recorded per student in publish_log.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);
test.afterAll(() => disconnectMoodle([demo.admin.id]));

let demo: DemoCourse;
const T0 = new Date("2026-10-12T10:00:00Z");

test.beforeAll(() => {
  demo = seedCourse();
  const db = e2eDb();
  connectMoodle(demo.admin.id);
  db.update(tasks).set({ assignId: 7_200_000 + demo.tasks.t1.id }).where(eq(tasks.id, demo.tasks.t1.id)).run();
  approveTaskGrades(demo.tasks.t1.id, demo.admin.id);
  // Students 01 and 02 met their TA for Task 1 (rated 8 and 4); Student 03 was absent; nobody else has a meeting
  const meet = (i: number, attended: boolean, score: number | null) =>
    db.insert(meetings).values({ courseId: demo.courseId, studentId: demo.students[i].id, graderId: demo.graders[0].id, taskId: demo.tasks.t1.id, meetingDate: "2026-10-12", attended, score, createdAt: T0, updatedAt: T0, updatedBy: demo.graders[0].id }).run();
  meet(0, true, 8);
  meet(1, true, 4);
  meet(2, false, null);
});

async function signInAdmin(browser: Browser): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill("admin.bootstrap@example.test");
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

const row = (page: Page, i: number) => page.locator(`[data-testid=publish-row][data-student="${demo.students[i].fullName}"]`);
const logs = () => e2eDb().select().from(publishLog).where(eq(publishLog.taskId, demo.tasks.t1.id)).all();

test("the old Tasks → Publish link opens Review → Publish; non-attendees are flagged red and the selection is what gets sent", async ({ browser }) => {
  const page = await signInAdmin(browser);
  await page.goto(`/admin/tasks/${demo.tasks.t1.id}/publish`);
  await expect(page).toHaveURL(new RegExp(`/admin/review\\?tab=publish&task=${demo.tasks.t1.id}`));
  await expect(page.getByTestId("tab-publish")).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("publish-row")).toHaveCount(24);
  await expect(page.getByTestId("publish-summary")).toContainText("24 ready");
  await expect(row(page, 0).getByTestId("meeting-chip")).toHaveAttribute("data-meeting", "attended");
  await expect(row(page, 0)).not.toHaveAttribute("data-flagged", "true");
  await expect(row(page, 2)).toHaveAttribute("data-flagged", "true");
  await expect(row(page, 5)).toHaveAttribute("data-flagged", "true");
  await expect(row(page, 5).getByTestId("meeting-chip")).toContainText("No TA meeting");
  await expect(page.getByTestId("publish-account")).toContainText("your Moodle account");

  await row(page, 3).getByTestId("publish-select").uncheck();
  await row(page, 4).getByTestId("publish-select").uncheck();
  await expect(page.getByTestId("publish-selection")).toContainText("22 of 24 selected");
  await page.getByTestId("publish-dry-run").click();
  await expect(page.getByTestId("publish-result")).toContainText("Dry run: 22 grades recorded");
  const sent = logs().map((l) => l.studentId);
  expect(sent).toHaveLength(22);
  expect(sent).not.toContain(demo.students[3].id);
  expect(sent).not.toContain(demo.students[4].id);
});

test("'Only students who attended' with a minimum rating holds the rest; the course remembers it", async ({ browser }) => {
  e2eDb().delete(publishLog).where(eq(publishLog.taskId, demo.tasks.t1.id)).run();
  const page = await signInAdmin(browser);
  await page.goto(`/admin/review?tab=publish&task=${demo.tasks.t1.id}`);
  await page.getByTestId("meeting-switch").getByRole("switch").click();
  await expect(page.getByTestId("publish-summary")).toContainText("22 held: no TA meeting");
  await expect(row(page, 2).getByTestId("publish-status")).toContainText("Held: no TA meeting");
  await expect(row(page, 2).getByTestId("publish-select")).toBeDisabled();
  await page.getByTestId("meeting-min-score").selectOption("6");
  await expect(row(page, 1).getByTestId("publish-status")).toContainText("Held: TA rating too low");
  await expect(page.getByTestId("publish-summary")).toContainText("1 ready");
  const course = e2eDb().select().from(courses).where(eq(courses.id, demo.courseId)).get()!;
  expect(course).toMatchObject({ publishRequiresMeeting: true, publishMinMeetingScore: 6 });
  await page.getByTestId("publish-dry-run").click();
  await expect(page.getByTestId("publish-result")).toContainText("Dry run: 1 grade recorded");
  expect(logs().map((l) => l.studentId)).toEqual([demo.students[0].id]);
  // the review list flags the held students for the reviewer too
  await page.goto(`/admin/review?tab=approved&task=${demo.tasks.t1.id}`);
  await expect(page.locator(`[data-testid=review-row][data-student="${demo.students[1].fullName}"]`).getByTestId("meeting-chip")).toHaveClass(/text-fail/);
  e2eDb().update(courses).set({ publishRequiresMeeting: false, publishMinMeetingScore: null }).where(eq(courses.id, demo.courseId)).run();
});
