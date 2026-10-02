import { type Browser, expect, type Page, test } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { encrypt } from "@/lib/crypto";
import { grades, publishLog, tasks, users } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { approveTaskGrades, e2eDb, seedCourse } from "./support/seed";
import { makeGrade } from "@/lib/allocation/testing/synthetic";
import { setOverride } from "@/lib/grades/adjustments";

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
  // publishing needs the admin's own Moodle token and linked assignments (the Moodle itself is faked in the app)
  process.env.ROSGRADER_SECRET_KEY = process.env.E2E_SECRET_KEY;
  db.update(users).set({ encMoodleToken: encrypt("synthetic-moodle-token") }).where(eq(users.id, demo.admin.id)).run();
  db.update(tasks).set({ assignId: 7_000_000 + demo.tasks.t1.id }).where(eq(tasks.id, demo.tasks.t1.id)).run();
  db.update(tasks).set({ assignId: 7_000_000 + demo.tasks.t31.id }).where(eq(tasks.id, demo.tasks.t31.id)).run();
  // Publish only sends approved grades: the reviewing admin (the first admin) approved Task 1
  approveTaskGrades(demo.tasks.t1.id, demo.admin.id);
  // an override entered while testing (safe mode): it must not survive Go live (fix round 1, item 1)
  setOverride(db, { id: demo.admin.id, role: "admin" }, demo.tasks.t31.id, demo.students[5].id, 3, "test: appeal decision");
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

const failFile = () => path.join(process.env.E2E_DATA_DIR!, "e2e-publish-fail.json");

test("safe mode: Publish shows the full preview but Apply is a Dry run — nothing goes to Moodle, nothing is marked published", async ({ browser }) => {
  const admin = await signInAdmin(browser);
  await admin.goto(`/admin/tasks/${demo.tasks.t1.id}/publish`);
  await expect(admin.getByTestId("publish-dry-run-note")).toContainText("Dry run");
  await expect(admin.getByTestId("publish-row")).toHaveCount(24);
  await expect(admin.getByTestId("publish-summary")).toContainText("24 ready");
  await expect(admin.getByTestId("publish-apply")).toHaveCount(0);
  await admin.getByTestId("publish-dry-run").click();
  await expect(admin.getByTestId("publish-result")).toContainText("Dry run: 24 grades recorded");
  const db = e2eDb();
  const logs = db.select().from(publishLog).where(eq(publishLog.taskId, demo.tasks.t1.id)).all();
  expect(logs).toHaveLength(24);
  expect(logs.every((l) => l.dryRun && l.status === "dry_run")).toBe(true);
  expect(db.select().from(grades).where(eq(grades.taskId, demo.tasks.t1.id)).all().every((g) => g.publishedAt === null)).toBe(true);
});

test("go live needs the typed word; it discards test grades, removes the banner and shows the Live chip; back to safe is one click", async ({ browser }) => {
  const admin = await signInAdmin(browser);
  await admin.goto("/admin/settings");
  await expect(admin.getByTestId("safety-banner")).toBeVisible();
  await admin.getByRole("button", { name: /Go live/ }).click();
  const dialog = admin.getByTestId("go-live-dialog");
  await expect(dialog.getByTestId("live-test-grades")).not.toHaveText("0");
  await expect(dialog.getByTestId("live-test-adjustments")).not.toHaveText("0");
  await expect(dialog.getByTestId("live-queued-mails")).toBeVisible();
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

  // the test override is gone: that student shows no grade instead of a "ready 3"
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/publish`);
  const ghost = admin.locator(`[data-testid=publish-row][data-student="${demo.students[5].fullName}"]`);
  await expect(ghost.getByTestId("publish-status")).toContainText("No grade");
  await expect(ghost.getByTestId("publish-score")).toHaveText("—");

  // live: Publish applies for real. One student's save fails; the others go out; the retry sends only that one.
  const failing = demo.students[1];
  mkdirSync(process.env.E2E_DATA_DIR!, { recursive: true });
  writeFileSync(failFile(), JSON.stringify([failing.moodleUserId]));
  await admin.goto(`/admin/tasks/${demo.tasks.t1.id}/publish`);
  await expect(admin.getByTestId("publish-dry-run-note")).toHaveCount(0);
  await expect(admin.getByTestId("publish-summary")).toContainText("24 ready");
  await admin.getByTestId("publish-apply").click();
  await admin.getByTestId("publish-confirm").click();
  await expect(admin.getByTestId("publish-result")).toContainText("Sent 23");
  await expect(admin.getByTestId("publish-result")).toContainText("1 failed");
  const bad = admin.locator(`[data-testid=publish-row][data-student="${failing.fullName}"]`);
  await expect(bad.getByTestId("publish-error")).toContainText("Invalid parameter");
  await expect(admin.locator('[data-testid=publish-row] [data-testid=publish-status]', { hasText: "Published" })).toHaveCount(23);

  rmSync(failFile(), { force: true });
  await bad.getByRole("button", { name: "Retry" }).click();
  await expect(bad.getByTestId("publish-status")).toContainText("Published");
  await expect(admin.locator('[data-testid=publish-row] [data-testid=publish-status]', { hasText: "Published" })).toHaveCount(24);
  const sent = e2eDb().select().from(publishLog).where(and(eq(publishLog.taskId, demo.tasks.t1.id), eq(publishLog.status, "sent"))).all();
  expect(sent).toHaveLength(24);
  expect(e2eDb().select().from(grades).where(eq(grades.taskId, demo.tasks.t1.id)).all().every((g) => g.publishedAt !== null)).toBe(true);
  // nothing left to send
  await expect(admin.getByTestId("publish-apply")).toBeDisabled();

  // back to safe: one click
  await admin.goto("/admin/settings");
  await admin.getByRole("button", { name: "Back to safe mode" }).click();
  await expect(admin.getByTestId("mode-switched")).toHaveText("Back in safe mode.");
  await expect(admin.getByTestId("safety-banner")).toBeVisible();
});
