import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { grades } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";
import { makeGrade } from "@/lib/allocation/testing/synthetic";

/**
 * Runs last (file name) because it flips the whole e2e server to live and back. Env is "0" in this suite, so the
 * admin may switch.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  const db = e2eDb();
  // a test grade saved "in safe mode"
  const g = makeGrade(db, demo.tasks.t31.id, demo.students[3].id, demo.graders[0].id, 5);
  db.update(grades).set({ isTest: true }).where(eq(grades.id, g.id)).run();
});

async function signInAdmin(browser: Browser): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill("admin.bootstrap@example.test");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("go live needs the typed word; it discards test grades, removes the banner and shows the Live chip; back to safe is one click", async ({ browser }) => {
  const admin = await signInAdmin(browser);
  await admin.goto("/admin/settings");
  await expect(admin.getByTestId("safety-banner")).toBeVisible();
  await admin.getByRole("button", { name: /Go live/ }).click();
  const dialog = admin.getByTestId("go-live-dialog");
  await expect(dialog.getByTestId("live-test-grades")).not.toHaveText("0");
  const discard = dialog.getByLabel(/Discard all test grades/);
  await expect(discard).toBeChecked();

  await dialog.getByLabel(/Type LIVE/).fill("live");
  await dialog.getByRole("button", { name: "Go live", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Type LIVE");
  await expect(admin.getByTestId("safety-banner")).toBeVisible();

  await dialog.getByLabel(/Type LIVE/).fill("LIVE");
  await dialog.getByRole("button", { name: "Go live", exact: true }).click();
  await expect(admin.getByTestId("mode-switched")).toHaveText("The app is live.");
  await expect(admin.getByTestId("safety-banner")).toHaveCount(0);
  await expect(admin.getByTestId("live-chip")).toBeVisible();
  await expect(admin.getByTestId("mode-last-switch")).toContainText("Admin Bootstrap");

  // the test grade was soft-deleted: that student is open for real grading again
  const rows = e2eDb().select().from(grades).where(and(eq(grades.taskId, demo.tasks.t31.id), eq(grades.studentId, demo.students[3].id))).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ isCurrent: false });
  expect(rows[0].discardedAt).not.toBeNull();

  // back to safe: one click
  await admin.getByRole("button", { name: "Back to safe mode" }).click();
  await expect(admin.getByTestId("mode-switched")).toHaveText("Back in safe mode.");
  await expect(admin.getByTestId("safety-banner")).toBeVisible();
});
