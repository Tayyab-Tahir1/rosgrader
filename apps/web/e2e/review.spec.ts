import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { prepareReview, seedCourse } from "./support/seed";
import { closeContexts, newContext } from "./support/contexts";

/**
 * The grading flow on a synthetic course with the fake checker: open → analysis → grading sheet pre-filled from
 * the report → answer what needs you → review summary → submit → view mode; draft autosave; similarity diff.
 */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
});

test.afterEach(closeContexts);

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

/** Answer every row the "Needs you" tab still lists (first option / a short comment). */
async function answerNeedsYou(sheet: Locator) {
  await sheet.getByRole("tab", { name: /Needs you/ }).click();
  for (let i = 0; i < 80; i++) {
    const unit = sheet.getByTestId("sheet-unit").first();
    if ((await unit.count()) === 0) break;
    const radio = unit.getByRole("radio").first();
    const box = unit.getByRole("checkbox").first();
    const select = unit.getByRole("combobox").first();
    const text = unit.getByRole("textbox").first();
    if (await radio.count()) await radio.check();
    else if (await box.count()) await box.check();
    else if (await select.count()) await select.selectOption({ index: 1 });
    else if (await text.count()) await text.fill("Good work — timer period fixed next time.");
    else break;
  }
}

test("a grader grades a student end-to-end: analysis on open, pre-filled sheet, summary, submit, view mode", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const student = demo.students[0]; // Student 01: Alpha's, to do, never opened
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  await expect(page.locator(`[data-testid=queue-row][data-student="${student.fullName}"]`)).toContainText("Runs when you open");
  await page.goto(`/review/${demo.tasks.t2.id}/${student.id}`);

  // the analysis starts by itself, then the report and the sheet appear
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  const sheet = page.getByTestId("grading-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("tab", { name: /Auto — verify/ })).toContainText(/\d+/);
  // identity codes are filled by the app
  await sheet.getByRole("tab", { name: /^All/ }).click();
  await expect(sheet.getByRole("textbox", { name: /Code of the student to grade/ })).toHaveValue(student.code!);

  // file tree + code viewer
  await expect(page.getByRole("tree", { name: "Submission files" })).toContainText("random_walker.py");

  await answerNeedsYou(sheet);
  const submit = sheet.getByTestId("sheet-submit");
  await expect(submit).toBeEnabled();
  await submit.click();
  const summary = page.getByTestId("submit-summary");
  await expect(summary.getByTestId("summary-counts")).toContainText(/\d+ auto kept · \d+ edited · \d+ answered manually/);
  await summary.getByTestId("confirm-submit").click();
  await expect(sheet).toHaveAttribute("data-mode", "view", { timeout: 15_000 });
  await expect(page.getByTestId("submitted-info")).toContainText("Submitted by Grader Alpha");

  await page.goto(`/queue/${demo.tasks.t2.id}`);
  const row = page.locator(`[data-testid=queue-row][data-student="${student.fullName}"]`);
  await expect(row).toContainText("Graded");
  await expect(row).toContainText(/auto/);
  expect(errors).toEqual([]);
});

test("the draft is saved on the server and comes back after switching students", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  const student = demo.students[15]; // Student 16: Alpha's, to do
  await page.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  const sheet = page.getByTestId("grading-sheet");
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  await sheet.getByRole("tab", { name: /^All/ }).click();
  const comment = sheet.getByRole("textbox", { name: /Comments to the student/ });
  await comment.fill("Draft: check the wheel spacing again.");
  // failed checks can be dropped into the comment as starting points
  await sheet.getByTestId("insert-snippets").click();
  await expect(comment).toHaveValue(/Draft: check the wheel spacing again\.\n- .+: Rule not met/);
  await comment.fill("Draft: check the wheel spacing again.");
  await expect(page.getByTestId("draft-state")).toHaveText("Draft saved", { timeout: 10_000 });
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  await page.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  await page.getByTestId("grading-sheet").getByRole("tab", { name: /^All/ }).click();
  await expect(page.getByTestId("grading-sheet").getByRole("textbox", { name: /Comments to the student/ })).toHaveValue("Draft: check the wheel spacing again.");
});

test("in the full-sheet layout, evidence opens in a drawer over the sheet", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  await page.goto(`/review/${demo.tasks.t2.id}/${demo.students[15].id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("group", { name: "Sheet layout" }).getByRole("button", { name: /Full sheet/ }).click();
  const sheet = page.getByTestId("grading-sheet");
  await sheet.getByRole("tab", { name: /Auto — verify/ }).click();
  await sheet.getByRole("button", { name: "Show evidence" }).first().click();
  const drawer = page.getByTestId("evidence-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("heading")).toContainText("random_walker.py");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
});

test("an identical peer is flagged and the shared file opens side by side", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  // Student 01 was analysed in the first test; Student 19 now has the same archive → re-analyse sees it
  await page.goto(`/review/${demo.tasks.t2.id}/${demo.students[0].id}?view=1`);
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  // the admin opens Student 19 (Bravo's) so its files are cached as a peer, then re-analyses Student 01
  await admin.goto(`/review/${demo.tasks.t2.id}/${demo.students[18].id}`);
  await expect(admin.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  await admin.goto(`/review/${demo.tasks.t2.id}/${demo.students[0].id}`);
  await admin.getByTestId("reanalyse").click();
  await expect(admin.getByTestId("analysis-progress")).toBeHidden({ timeout: 45_000 });
  await admin.getByRole("tab", { name: /Similarity/ }).click();
  const similar = admin.getByTestId("similar-student").filter({ hasText: "Student 19" });
  await expect(similar).toContainText("91%");
  await similar.getByRole("button", { name: "random_walker.py" }).click();
  await expect(admin.getByTestId("side-by-side")).toContainText("This student");
  await expect(admin.getByTestId("side-by-side").locator("tr.bg-warn-bg\\/70").first()).toBeVisible();
  await page.close();
});

test("graders cannot open files or peers of students who are not theirs", async ({ browser }) => {
  const page = await signIn(browser, "grader.bravo@example.test");
  const theirs = demo.students[0].id; // Alpha's
  const file = await page.request.get(`/review/${demo.tasks.t2.id}/${theirs}/file?path=x.py`);
  expect(file.status()).toBe(403);
  const original = await page.request.get(`/review/${demo.tasks.t2.id}/${theirs}/original`);
  expect(original.status()).toBe(403);
  const peer = await page.request.get(`/review/${demo.tasks.t2.id}/${theirs}/peer?peer=${demo.students[18].id}&file=random_walker.py`);
  expect(peer.status()).toBe(403);
});
