import { type Browser, expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { seedCourse } from "./support/seed";
import { closeContexts, newContext } from "./support/contexts";

/** Grader queue on a synthetic course: rotation warnings up front, confirmation before opening, drop, access. */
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

test("the queue warns about students graded before: summary, highlighted rows last, hover card on focus", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  await expect(page.getByRole("heading", { name: "My queue · Task 2" })).toBeVisible();
  await expect(page.getByTestId("rotation-summary")).toContainText("3 of your 8 students");
  const rows = page.getByTestId("queue-row");
  await expect(rows).toHaveCount(8);
  // rotation rows are the last three and carry the highlight + chip
  for (const i of [5, 6, 7]) {
    await expect(rows.nth(i)).toHaveAttribute("data-rotation", "true");
    // Task 1 is the previous task: a strong repeat (S27)
    await expect(rows.nth(i).getByTestId("rotation-chip")).toContainText("You graded them in the previous task");
    await expect(rows.nth(i).getByTestId("rotation-chip")).toHaveAttribute("data-level", "strong");
  }
  await expect(rows.nth(0)).not.toHaveAttribute("data-rotation", "true");
  // similarity is flagged with neutral wording
  await expect(page.getByTestId("similarity-chip").first()).toContainText("Similar to Student");

  await rows.nth(5).getByTestId("rotation-chip").focus();
  const card = page.getByTestId("rotation-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Task 1");
  await expect(card.getByRole("link", { name: /Open that grade/ })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: "Hide students I graded before" }).click();
  await expect(rows).toHaveCount(5);
  await page.getByRole("link", { name: "Show students I graded before" }).click();
  await expect(rows).toHaveCount(8);
  expect(errors).toEqual([]);
});

test("opening a student graded before asks first; confirming opens the review and is remembered", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  const row = page.locator('[data-testid=queue-row][data-rotation=true]').filter({ has: page.getByText("To do") }).first();
  const name = (await row.getAttribute("data-student"))!;
  await row.getByRole("link", { name }).click();
  const dialog = page.getByTestId("rotation-confirm");
  await expect(dialog).toContainText(`You graded ${name} before`);
  await dialog.getByRole("button", { name: "Back to queue" }).click();
  await expect(page).toHaveURL(new RegExp(`/queue/${demo.tasks.t2.id}$`));

  await row.getByRole("link", { name }).click();
  await page.getByTestId("rotation-confirm").getByRole("button", { name: "Open anyway" }).click();
  await expect(page).toHaveURL(new RegExp(`/review/${demo.tasks.t2.id}/\\d+$`));
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByRole("tree", { name: "Submission files" })).toBeVisible();

  // direct URL to another rotation student shows the server-side interstitial, before anything loads
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  const other = page.locator('[data-testid=queue-row][data-rotation=true]').filter({ hasNot: page.getByText(name, { exact: true }) }).first();
  const otherHref = await other.getByRole("link").first().getAttribute("href");
  await page.goto(otherHref!);
  await expect(page.getByTestId("rotation-interstitial")).toBeVisible();
  // …and viewing does not get round it: ?view=1 still asks, the file routes refuse until confirmed
  await page.goto(`${otherHref}?view=1`);
  await expect(page.getByTestId("rotation-interstitial")).toBeVisible();
  for (const route of ["file?path=package.xml", "original"]) {
    const res = await page.request.get(`${otherHref}/${route}`);
    expect(res.status()).toBe(403);
    expect((await res.json()).error).toMatch(/graded this student before/);
  }
});

test("a grader drops a student with a reason; the row leaves their queue", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  await page.goto(`/queue/${demo.tasks.t2.id}?show=to-do`);
  const rows = page.getByTestId("queue-row");
  const before = await rows.count();
  const name = (await rows.first().getAttribute("data-student"))!;
  await rows.first().getByRole("button", { name: `Drop ${name}` }).click();
  const dialog = page.getByTestId("drop-dialog");
  await dialog.getByRole("button", { name: "Conflict of interest" }).click();
  await dialog.getByRole("button", { name: "Drop student" }).click();
  await expect(dialog).toBeHidden();
  await expect(rows).toHaveCount(before - 1);
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});

test("a grader cannot reach another grader's student by URL, nor an unknown task", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  // Student 03 (index 2) is Charlie's in Task 2
  const theirs = demo.students[2].id;
  await page.goto(`/review/${demo.tasks.t2.id}/${theirs}`);
  await expect(page.getByRole("heading", { name: "This student is not allocated to you" })).toBeVisible();
  await expect(page.getByText("Student 03")).toHaveCount(0);
  const missing = await page.goto("/queue/999999");
  expect(missing?.status()).toBe(404);
});

test("keyboard: j/k move the selection and Enter opens the selected student", async ({ browser }) => {
  const page = await signIn(browser, "grader.bravo@example.test");
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  const rows = page.getByTestId("queue-row");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("j");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("k");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/review/${demo.tasks.t2.id}/\\d+`));
});

test("the course switcher lists every course and switching changes the task list", async ({ browser }) => {
  const other = seedCourse({ name: "IAS0220_EN_2027_sügis", term: "2027 Autumn" });
  const page = await signIn(browser, "grader.alpha@example.test");
  await page.goto("/profile");
  await page.getByRole("button", { name: /Course: IAS0220 · 2027 Autumn/ }).click();
  await page.getByRole("menuitem", { name: "IAS0220 · 2026 Autumn" }).first().click();
  await expect(page).toHaveURL(/\/queue$/);
  await expect(page.getByTestId("queue-task-card").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Course: IAS0220 · 2026 Autumn/ })).toBeVisible();
  await page.getByRole("button", { name: /Course: IAS0220 · 2026 Autumn/ }).click();
  await page.getByRole("menuitem", { name: "IAS0220 · 2027 Autumn" }).click();
  await expect(page.getByRole("button", { name: /Course: IAS0220 · 2027 Autumn/ })).toBeVisible();
  await expect(page).toHaveURL(/\/queue$/);
  await page.getByRole("button", { name: "Switch task" }).click();
  await page.getByRole("menuitem", { name: "Task 3.1" }).click();
  await expect(page).toHaveURL(new RegExp(`/queue/${other.tasks.t31.id}$`));
});

test("a grader's page never carries other graders' points or comments (only task and name)", async ({ browser }) => {
  const page = await signIn(browser, "grader.bravo@example.test");
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  await expect(page.getByTestId("queue-row").first()).toBeVisible();
  const html = await page.content();
  // Student 22's Task 1 grade by Grader Alpha carries this comment
  expect(html).not.toContain("Clean package, nodes named correctly");
});
