import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { and, eq } from "drizzle-orm";
import { gradeDrafts, grades, rubricVersions, users } from "@/lib/db/schema";
import { assignToTask, editRubric, getTaskRubricVersionId, publishVersion } from "@/lib/rubrics/repo";
import { e2eDb, prepareReview, seedCourse } from "./support/seed";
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
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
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

  // Submit stays disabled until every required row has an answer
  const submit = sheet.getByTestId("sheet-submit");
  await expect(submit).toBeDisabled();
  await answerNeedsYou(sheet);
  await expect(submit).toBeEnabled();
  await submit.click();
  const summary = page.getByTestId("submit-summary");
  await expect(summary.getByTestId("summary-counts")).toContainText(/\d+ auto kept · (\d+ from AI · )?\d+ edited · \d+ answered manually/);
  const points = ((await summary.getByTestId("summary-points").textContent()) ?? "").trim().split(/\s+/)[0];
  await summary.getByTestId("confirm-submit").click();
  await expect(sheet).toHaveAttribute("data-mode", "view", { timeout: 15_000 });
  // the responses-sheet row waits for the reviewing admin's approval (S9)
  await expect(page.getByTestId("submitted-info")).toContainText(/Submitted by Grader Alpha · .+/);
  await expect(page.getByTestId("submitted-info").getByTestId("sheet-after-approval")).toBeVisible();

  await page.goto(`/queue/${demo.tasks.t2.id}`);
  const row = page.locator(`[data-testid=queue-row][data-student="${student.fullName}"]`);
  await expect(row.getByTestId("review-chip")).toHaveText("Submitted");
  await expect(row).toContainText(/auto/);
  await expect(row.getByTestId("queue-points")).toHaveText(points);
  expect(errors).toEqual([]);
});

test("the admin sees the submitted grade on the task's grades page and can adjust it", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const student = demo.students[0];
  await admin.goto(`/admin/tasks/${demo.tasks.t2.id}/grades`);
  const row = admin.locator(`[data-testid=score-row][data-student="${student.fullName}"]`);
  const before = Number(await row.getByTestId("final-score").textContent());
  expect(before).toBeGreaterThan(0);
  await expect(row.getByTestId("sheet-state")).toHaveText("row goes to the sheet after approval");
  await row.getByRole("button", { name: `Adjust points for ${student.fullName}` }).click();
  const dialog = admin.getByTestId("adjust-dialog");
  await dialog.getByLabel(/Points/).fill("-1");
  await dialog.getByLabel("Reason").fill("style: unused imports");
  await dialog.getByRole("button", { name: "Add adjustment" }).click();
  await expect(dialog).toBeHidden();
  await expect(row.getByTestId("final-score")).toHaveText(String(before - 1));
  // the student name opens the submitted grade read-only
  await row.getByRole("link", { name: student.fullName }).click();
  await expect(admin.getByTestId("grading-sheet")).toHaveAttribute("data-mode", "view");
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
  // the pointer still rests where "Show evidence" was, which can now be over copied lines in the drawer: their
  // hover popover would rightly take the first Escape. Move it off and let the popover close before pressing Escape.
  await page.mouse.move(1, 1);
  await expect(page.getByTestId("section-popover")).toBeHidden();
  await expect.poll(() => drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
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

test("a grader's own server actions refuse another grader's student when posted directly", async ({ browser }) => {
  const page = await signIn(browser, "grader.bravo@example.test");
  const alphas = demo.students[1]; // Student 02: Alpha's
  await page.goto(`/queue/${demo.tasks.t2.id}`);
  await page.locator("[data-testid=queue-row] a").first().click();
  if (await page.getByTestId("rotation-interstitial").count()) await page.getByRole("button", { name: "Open anyway" }).click();
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  // capture the draft autosave Bravo's page sends for Bravo's own student…
  const sent = page.waitForRequest((r) => r.method() === "POST" && Boolean(r.headers()["next-action"]));
  await page.getByTestId("grading-sheet").getByRole("tab", { name: /^All/ }).click();
  await page.getByTestId("grading-sheet").getByRole("textbox", { name: /Comments to the student/ }).fill("mine");
  const draft = await sent;
  const [taskId, , answers] = JSON.parse(draft.postData()!) as [number, number, Record<string, unknown>];
  // …and replay it with Alpha's student id (bound arguments travel in the body)
  const replay = await page.request.post(draft.url(), {
    headers: { "next-action": draft.headers()["next-action"], "content-type": draft.headers()["content-type"], accept: "text/x-component" },
    data: JSON.stringify([taskId, alphas.id, answers]),
  });
  expect(await replay.text()).toContain("This student is not allocated to you");
  const db = e2eDb();
  const bravo = db.select().from(users).where(eq(users.email, "grader.bravo@example.test")).get()!;
  const mine = (t: typeof gradeDrafts | typeof grades) => and(eq(t.taskId, taskId), eq(t.studentId, alphas.id), eq(t.graderId, bravo.id));
  expect(db.select().from(gradeDrafts).where(mine(gradeDrafts)).all()).toEqual([]);
  expect(db.select().from(grades).where(mine(grades)).all()).toEqual([]);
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

test("a grade made with an older sheet version says so (resubmitting keeps that version)", async ({ browser }) => {
  // the admin edits the task's sheet after Student 01 was graded: v2 is published and assigned
  const db = e2eDb();
  const admin = { id: demo.admin.id, role: "admin" as const };
  const assigned = getTaskRubricVersionId(db, demo.tasks.t2.id)!;
  const rubricId = db.select().from(rubricVersions).where(eq(rubricVersions.id, assigned)).get()!.rubricId;
  const v2 = editRubric(db, admin, rubricId).versionId;
  publishVersion(db, admin, v2);
  assignToTask(db, admin, v2, demo.tasks.t2.id);

  const page = await signIn(browser, "grader.alpha@example.test");
  await page.goto(`/review/${demo.tasks.t2.id}/${demo.students[0].id}`);
  await expect(page.getByTestId("older-sheet-notice")).toHaveText(/Graded with sheet v1; the task now uses v2 — the reviewer can accept it on v1 or return it for a regrade/);
  await page.getByRole("button", { name: "Edit & resubmit" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Edit & resubmit" }).click();
  await expect(page.getByTestId("older-sheet-notice")).toBeVisible();
});
