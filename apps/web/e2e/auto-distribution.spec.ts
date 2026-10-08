import { type Browser, expect, type Page, test } from "@playwright/test";
import { autoDistributeTask } from "@/lib/allocation/auto";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { makeStudents, makeSubmission } from "@/lib/allocation/testing/synthetic";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/** S37: Admin → Settings → Automatic distribution, and what the allocation page shows while it is on. */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse({ name: "S37AUTO_EN", term: "Auto test" });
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

test("switching it on hands out what waits; new arrivals follow; switching off makes it manual again", async ({ browser }, testInfo) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const errors: string[] = [];
  admin.on("pageerror", (e) => errors.push(String(e)));

  await admin.goto("/admin/settings#distribution");
  const row = admin.getByTestId("auto-course").filter({ hasText: "S37AUTO · Auto test" });
  await expect(row.getByTestId("auto-status")).toHaveText("off");
  // Task 3.1: 20 submitted, a draft and a running extension are not handed out
  await expect(row.getByTestId("auto-waiting")).toContainText("Task 3.1 (18)");
  await admin.getByTestId("auto-settings").screenshot({ path: testInfo.outputPath("settings-off.png") });

  await row.getByRole("button", { name: "Turn on" }).click();
  await expect(admin.getByTestId("auto-saved")).toHaveText(/Automatic distribution is on — \d+ submissions handed out now\./);
  await expect(row.getByTestId("auto-status")).toHaveText("on");
  await expect(row.getByTestId("auto-waiting")).toHaveCount(0);

  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  await expect(admin.getByTestId("auto-on")).toBeVisible();
  await expect(admin.getByTestId("board-row")).toHaveCount(18);
  await expect(admin.getByText(/Last distribute made automatically/)).toBeVisible();
  await admin.screenshot({ path: testInfo.outputPath("allocation-on.png") });
  // S38: Task 3.2's deadline is still ahead: the banner says what is held back until then
  await admin.goto(`/admin/tasks/${demo.tasks.t32.id}/allocation`);
  await expect(admin.getByTestId("auto-hold")).toContainText("Until the deadline");
  await expect(admin.getByTestId("auto-hold")).toContainText("each grader takes at most their share of");
  await admin.screenshot({ path: testInfo.outputPath("allocation-hold.png") });

  // a late arrival, picked up by the next pass (run here instead of waiting for the 15-minute timer)
  const db = e2eDb();
  const [late] = makeStudents(db, demo.courseId, 1, 990_000 + (Date.now() % 1000));
  makeSubmission(db, demo.tasks.t31.id, late.id, { late: true, at: new Date() });
  expect(autoDistributeTask(db, demo.tasks.t31.id)?.assignments).toHaveLength(1);
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  await expect(admin.getByTestId("board-row")).toHaveCount(19);

  await admin.goto("/admin/settings#distribution");
  await row.getByRole("button", { name: "Turn off" }).click();
  await expect(admin.getByTestId("auto-saved")).toHaveText("Automatic distribution is off: distribution is manual again.");
  await expect(row.getByTestId("auto-status")).toHaveText("off");
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  await expect(admin.getByTestId("auto-on")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("graders see automatic assignments in their notifications", async ({ browser }) => {
  const grader = await signIn(browser, "grader.alpha@example.test");
  await grader.goto("/notifications");
  await expect(grader.getByText("assigned to you automatically today.").first()).toBeVisible();
});
