import { type Browser, expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { closeContexts, newContext } from "./support/contexts";
import { seedCourse } from "./support/seed";

/** S28a: the per-task Submissions tab — who submitted, who grades them, filters, Assign to…, and the phone layout. */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
});
test.afterEach(closeContexts);

async function signIn(browser: Browser, email: string, viewport?: { width: number; height: number }): Promise<Page> {
  const page = await (await newContext(browser, viewport ? { viewport } : undefined)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("a task opens on its Submissions tab: who submitted, filter counts, and the collapsed Not submitted list", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const errors: string[] = [];
  admin.on("pageerror", (e) => errors.push(String(e)));
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}`);
  await expect(admin).toHaveURL(new RegExp(`/admin/tasks/${demo.tasks.t31.id}/submissions$`));
  await expect(admin.getByRole("heading", { level: 1, name: "Submissions · Task 3.1" })).toBeVisible();
  const tabs = admin.getByRole("navigation", { name: "Task sections" }).getByRole("link");
  await expect(tabs.first()).toHaveText("Submissions");
  await expect(tabs.first()).toHaveAttribute("aria-current", "page");
  // Task 3.1: 20 submission rows (one a draft), nobody distributed yet, one late
  await expect(admin.getByTestId("submission-row")).toHaveCount(20);
  const chips = admin.getByRole("navigation", { name: "Filter submissions" });
  await expect(chips.getByRole("link", { name: /^All/ })).toContainText("20");
  await expect(chips.getByRole("link", { name: /^Submitted/ })).toContainText("19");
  await expect(chips.getByRole("link", { name: /^Unassigned/ })).toContainText("20");
  await expect(chips.getByRole("link", { name: /^Late/ })).toContainText("1");
  const draft = admin.getByTestId("submission-row").filter({ hasText: "Draft" });
  await expect(draft).toHaveCount(1);
  await expect(draft).toContainText("Unassigned");
  // the 4 students without a submission sit in a collapsed section
  const missing = admin.getByTestId("not-submitted");
  await expect(missing).not.toHaveAttribute("open");
  await expect(missing.getByRole("listitem").first()).toBeHidden();
  await missing.getByText("Not submitted (4)").click();
  await expect(missing.getByRole("listitem")).toHaveCount(4);
  expect(errors).toEqual([]);
});

test("clicking a task's progress in the overview opens its Submissions tab", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/overview");
  const cards = admin.locator('[aria-label="Progress per task"] a');
  await expect(cards.first()).toBeVisible();
  for (const href of await cards.evaluateAll((links) => links.map((a) => a.getAttribute("href")))) expect(href).toMatch(/^\/admin\/tasks\/\d+\/submissions$/);
  await cards.first().click();
  await expect(admin.getByRole("heading", { level: 1, name: /^Submissions · / })).toBeVisible();
});

test("filters, search and sort live in the URL; Open goes to the read-only review", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const base = `/admin/tasks/${demo.tasks.t31.id}/submissions`;
  await admin.goto(base);
  await admin.getByRole("navigation", { name: "Filter submissions" }).getByRole("link", { name: /^Late/ }).click();
  await expect(admin).toHaveURL(`${base}?show=late`);
  await expect(admin.getByTestId("submission-row")).toHaveCount(1);
  await expect(admin.getByTestId("submission-row")).toContainText("Late");
  await admin.goto(base);
  await admin.getByRole("searchbox", { name: "Search by name or code" }).fill("student 05");
  await admin.getByRole("searchbox", { name: "Search by name or code" }).press("Enter");
  await expect(admin).toHaveURL(/q=student\+05/);
  await expect(admin.getByTestId("submission-row")).toHaveCount(1);
  await admin.goto(base);
  await admin.getByRole("link", { name: "Submitted", exact: true }).click(); // the column header
  await expect(admin).toHaveURL(`${base}?sort=submitted`);
  await admin.getByRole("link", { name: "Submitted", exact: true }).click();
  await expect(admin).toHaveURL(`${base}?sort=submitted&dir=desc`);
  const row = admin.getByTestId("submission-row").first();
  const name = (await row.getAttribute("data-student"))!;
  await row.getByRole("link", { name: "Open" }).click();
  await expect(admin).toHaveURL(new RegExp(`/review/${demo.tasks.t31.id}/\\d+\\?view=1$`));
  await expect(admin.getByText(name).first()).toBeVisible();
});

test("Assign to… gives an unassigned student a grader through the allocation board's dialog", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/submissions?show=unassigned`);
  const row = admin.getByTestId("submission-row").first();
  const name = (await row.getAttribute("data-student"))!;
  await row.getByRole("button", { name: `Assign ${name}` }).click();
  const dialog = admin.getByTestId("reassign-dialog");
  await expect(dialog.getByRole("heading", { name: `Assign ${name}` })).toBeVisible();
  const submit = dialog.getByRole("button", { name: /^Assign to / });
  const grader = (await submit.textContent())!.trim().replace(/^Assign to /, "");
  await submit.click();
  await expect(dialog).toBeHidden();
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/submissions`);
  await expect(admin.locator(`[data-testid="submission-row"][data-student="${name}"]`)).toContainText(grader);
  await expect(admin.getByRole("navigation", { name: "Filter submissions" }).getByRole("link", { name: /^Unassigned/ })).toContainText("19");
});

test("a distributed task shows graders, review states and the copy-group chip", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/tasks/${demo.tasks.t2.id}/submissions`);
  await expect(admin.getByTestId("submission-row")).toHaveCount(22);
  await expect(admin.getByTestId("copy-group-chip").first()).toBeVisible();
  await expect(admin.getByTestId("submission-row").filter({ hasText: "To review" }).first()).toBeVisible();
  await expect(admin.getByTestId("submission-row").filter({ hasText: "Unassigned" })).toHaveCount(0);
  await expect(admin.getByRole("navigation", { name: "Filter submissions" }).getByRole("link", { name: /^Unassigned/ })).toContainText("0");
});

test("fits a 320 px screen without sideways page scroll; graders cannot open it", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test", { width: 320, height: 720 });
  await admin.goto(`/admin/tasks/${demo.tasks.t2.id}/submissions`);
  await expect(admin.getByTestId("submission-row").first()).toBeVisible();
  expect(await admin.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  const grader = await signIn(browser, "grader.charlie@example.test");
  await grader.goto(`/admin/tasks/${demo.tasks.t2.id}/submissions`);
  await expect(grader).toHaveURL(/\/queue$/);
});
