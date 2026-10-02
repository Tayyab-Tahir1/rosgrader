import { type Browser, expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { seedCourse } from "./support/seed";
import { closeContexts, newContext } from "./support/contexts";

/** Admin allocation on a synthetic course: Distribute with preview, drops → pool → rebalance, reassign with rotation confirm. */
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

test("Distribute: preview shows the fair split and repeat pairs; apply assigns everyone eligible", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const errors: string[] = [];
  admin.on("pageerror", (e) => errors.push(String(e)));
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  await expect(admin.getByRole("heading", { name: "Allocation · Task 3.1" })).toBeVisible();
  // 20 submitted: 1 draft and 1 on a future extension are not handed out
  await expect(admin.getByText("Waiting — extension")).toBeVisible();
  await admin.getByTestId("action-distribute").click();
  const preview = admin.getByTestId("distribution-preview");
  await expect(preview.getByTestId("preview-summary")).toHaveText(/^\d+( · \d+)+$/);
  const summary = (await preview.getByTestId("preview-summary").textContent())!.split(" · ").map(Number);
  expect(summary.reduce((a, b) => a + b, 0)).toBe(18);
  expect(Math.max(...summary) - Math.min(...summary)).toBeLessThanOrEqual(1);
  await preview.getByRole("button", { name: /Apply · assign 18/ }).click();
  await expect(preview).toBeHidden();
  await expect(admin.getByTestId("board-row")).toHaveCount(18);
  // once distributed, only "Distribute new" is offered
  await expect(admin.getByTestId("action-distribute_new")).toBeVisible();
  await expect(admin.getByTestId("action-distribute")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a grader's drop lands in the pool with a badge; Rebalance gives it to someone else", async ({ browser }) => {
  const grader = await signIn(browser, "grader.alpha@example.test");
  await grader.goto(`/queue/${demo.tasks.t31.id}`);
  const first = grader.getByTestId("queue-row").first();
  const name = (await first.getAttribute("data-student"))!;
  await first.getByRole("button", { name: `Drop ${name}` }).click();
  await grader.getByTestId("drop-dialog").getByRole("button", { name: "Drop student" }).click();
  await expect(grader.getByText(name, { exact: true })).toHaveCount(0);

  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  const entry = admin.getByTestId("pool-entry").filter({ hasText: name });
  await expect(entry.getByTestId("drop-badge")).toContainText("Dropped by Grader Alpha");
  await expect(entry.getByTestId("drop-badge")).toContainText("needs reassignment");
  await expect(admin.getByTestId("grader-load").filter({ hasText: "Grader Alpha" })).toContainText("can take 1");

  await admin.getByTestId("action-rebalance").click();
  const preview = admin.getByTestId("distribution-preview");
  const row = preview.getByRole("row").filter({ hasText: name });
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("Grader Alpha");
  await preview.getByRole("button", { name: /Apply · assign 1/ }).click();
  await expect(admin.getByTestId("pool-entry")).toHaveCount(0);
});

test("reassigning to someone who graded the student before needs an explicit confirmation", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  // Student 02 was graded by Grader Alpha in Task 1 (and 2)
  const row = admin.getByTestId("board-row").filter({ hasText: "Student 02" });
  await row.getByRole("button", { name: "Reassign Student 02" }).click();
  const dialog = admin.getByTestId("reassign-dialog");
  const alpha = dialog.getByRole("radio", { name: /Grader Alpha/ });
  await expect(alpha).toContainText("graded in Task 1");
  await alpha.click();
  const submit = dialog.getByRole("button", { name: /Assign to Grader Alpha/ });
  await expect(submit).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(row.getByTestId("board-rotation-chip")).toBeVisible();
  await row.getByTestId("board-rotation-chip").hover();
  await expect(admin.getByTestId("rotation-card")).toContainText("Grader Alpha graded Student 02 before");
});

test("graders cannot open the allocation board", async ({ browser }) => {
  const grader = await signIn(browser, "grader.bravo@example.test");
  await grader.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  await expect(grader).toHaveURL(/\/queue$/);
});
