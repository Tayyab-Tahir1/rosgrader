import { type Browser, expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { seedCourse } from "./support/seed";
import { closeContexts, newContext } from "./support/contexts";

/** Admin point adjustments, final-score overrides and the automatic late penalty; graders see them read-only. */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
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

test("an admin adds a bonus and overrides a final score; the grader sees both with reasons", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const t1 = demo.tasks.t1.id;
  await admin.goto(`/admin/tasks/${t1}/grades`);
  // Student 02 was graded by Grader Alpha in Task 1
  const row = admin.locator('[data-testid=score-row][data-student="Student 02"]');
  const before = Number(await row.getByTestId("final-score").textContent());
  await row.getByRole("button", { name: "Adjust points for Student 02" }).click();
  const adjust = admin.getByTestId("adjust-dialog");
  await adjust.getByLabel(/Points/).fill("1.5");
  await adjust.getByLabel("Reason").fill("bonus: extra feature");
  await adjust.getByRole("button", { name: "Add adjustment" }).click();
  await expect(adjust).toBeHidden();
  await expect(row.getByTestId("final-score")).toHaveText(String(before + 1.5));
  await expect(row.getByTestId("adjustment-chip")).toContainText("bonus: extra feature");

  await row.getByRole("button", { name: "Override the final score of Student 02" }).click();
  const ov = admin.getByTestId("override-dialog");
  await ov.getByLabel("Final score").fill("4");
  await ov.getByLabel("Reason").fill("appeal decision");
  await ov.getByRole("button", { name: "Set final score" }).click();
  await expect(row.getByTestId("final-score")).toHaveText("4");

  const grader = await signIn(browser, "grader.alpha@example.test");
  await grader.goto(`/review/${t1}/${demo.students[1].id}?view=1`);
  const breakdown = grader.getByTestId("score-breakdown");
  await expect(breakdown.getByTestId("score-adjustment")).toContainText("bonus: extra feature");
  await expect(breakdown.getByTestId("score-override")).toContainText("appeal decision");
  // graders cannot reach the admin screen or its actions
  await grader.goto(`/admin/tasks/${t1}/grades`);
  await expect(grader).toHaveURL(/\/queue$/);

  await admin.goto(`/admin/audit?area=grade`);
  await expect(admin.getByTestId("audit-row").first()).toContainText("grade.override_set");
});

test("turning on the automatic late penalty adds a visible system adjustment to late work only", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const t1 = demo.tasks.t1.id;
  await admin.goto(`/admin/tasks/${t1}/settings`);
  await admin.getByLabel("Apply a late penalty").check();
  await admin.getByLabel("Points per day").fill("1");
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByText(/late penalty updated on 1 grade/)).toBeVisible();
  await admin.goto(`/admin/tasks/${t1}/grades`);
  const late = admin.locator('[data-testid=score-row][data-student="Student 03"]');
  await expect(late.getByTestId("adjustment-chip")).toContainText("−2");
  await expect(late.getByTestId("adjustment-chip")).toContainText("late (auto)");
  const onTime = admin.locator('[data-testid=score-row][data-student="Student 04"]');
  await expect(onTime.getByTestId("adjustment-chip")).toHaveCount(0);
});
