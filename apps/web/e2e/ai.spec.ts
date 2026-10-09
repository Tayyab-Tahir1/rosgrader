import { type Browser, expect, type Page, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { closeContexts, newContext } from "./support/contexts";
import { FAKE_AI_KEY, FAKE_AI_PORT, FAKE_GITHUB_TOKEN } from "./support/ai-constants";
import { and, eq } from "drizzle-orm";
import { allocations, analysisRuns, grades, submissions, tasks } from "@/lib/db/schema";
import { e2eDb, prepareReview, seedCourse } from "./support/seed";

/** AI assistance (BYOK): guided key setup on the profile, then the AI check that runs on a grader's first open (S40). */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
});

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("the profile walks a grader through adding a key: pick, test, choose a model, save — and never shows the key again", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  await page.goto("/profile");
  const panel = page.getByTestId("ai-assistant");
  // the one-step setup comes first; the guided provider form is under More options
  await expect(panel.getByTestId("quick-key-setup")).toBeVisible();
  await panel.getByTestId("ai-more-options").locator("summary").click();
  await expect(page.getByTestId("ai-chatgpt-plan-note")).toContainText("Sign in with ChatGPT");
  await expect(panel.getByRole("option", { name: /ChatGPT plan/ })).toBeDisabled();
  // presets come with a link to get a free key
  await expect(page.getByTestId("ai-key-help").getByRole("link")).toHaveAttribute("href", /aistudio\.google\.com/);
  await panel.getByLabel("1. Provider").selectOption("custom");
  await panel.getByLabel("Base URL").fill(`http://127.0.0.1:${FAKE_AI_PORT}/v1`);

  // a wrong key is explained plainly
  await panel.getByLabel("3. Paste the key").fill("not-the-right-key-123");
  await panel.getByTestId("ai-test-key").click();
  await expect(panel.getByTestId("ai-test-error")).toContainText("rejected the key");

  await panel.getByLabel("3. Paste the key").fill(FAKE_AI_KEY);
  await panel.getByTestId("ai-test-key").click();
  await expect(panel.getByTestId("ai-test-ok")).toContainText("2 models available");
  // S34: testing must not reset the form — the provider shown is the one "Save key" sends
  await expect(panel.getByLabel("1. Provider")).toHaveValue("custom");
  await panel.getByTestId("ai-model-select").selectOption("fake-model");
  await panel.getByTestId("ai-save-key").click();
  await expect(panel.getByTestId("ai-saved")).toBeVisible();
  const saved = panel.getByTestId("ai-saved-key");
  await expect(saved).toContainText("Custom (base URL)");
  await expect(saved).toContainText("key saved");
  // the key is not in the page any more (not in the DOM text, not in any input value)
  await page.reload();
  const html = await page.content();
  expect(html).not.toContain(FAKE_AI_KEY);
  await expect(panel.getByLabel("3. Paste the key")).toHaveValue("");
});

test("S40: the AI check runs on the first open, fills the rows that need the grader, is kept for the next open, and runs again on request; no personal data is sent", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  // a student of Grader Alpha whose synthetic archive ("param-topic") leaves several rows to a human, still ungraded
  const db = e2eDb();
  const mine = db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, demo.graders[0].id))).all();
  const graded = new Set(db.select().from(grades).where(and(eq(grades.taskId, demo.tasks.t2.id), eq(grades.isCurrent, true))).all().map((g) => g.studentId));
  const student = mine
    .map((a) => demo.students.find((s) => s.id === a.studentId)!)
    .find((s) => demo.students.indexOf(s) % 8 === 4 && !graded.has(s.id))!;
  expect(student, "a param-topic student of Grader Alpha").toBeTruthy();
  const sentNow = () => readFileSync(process.env.E2E_AI_LOG!, "utf8");
  writeFileSync(process.env.E2E_AI_LOG!, "");
  await page.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  const sheet = page.getByTestId("grading-sheet");

  // automatic: no click — the run starts once the analysis is done and its answers land in the sheet
  const panel = page.getByTestId("ai-panel");
  await expect(panel.getByTestId("ai-result")).toBeVisible({ timeout: 30_000 });
  await expect(panel.getByTestId("ai-status")).toContainText(/filled [1-9]\d* rows?/);
  await expect(panel.getByTestId("ai-suggest")).toHaveText(/Run again/);
  // a note says the answers are in, until it is closed
  await expect(panel.getByTestId("ai-landed")).toContainText("AI answers are in:");
  await panel.getByTestId("ai-landed-close").click();
  await expect(panel.getByTestId("ai-landed")).toBeHidden();
  await expect(sheet.getByTestId("ai-checking")).toHaveCount(0);
  await expect(page.getByTestId("ai-footnote")).toContainText(/[1-9]\d* unusable answers? ignored/);
  await expect(page.getByTestId("ai-footnote")).toContainText("names, emails and codes are removed");
  await sheet.getByRole("tab", { name: /^All/ }).click();
  const byAi = sheet.getByTestId("sheet-unit").filter({ has: page.getByTestId("ai-chip") }).filter({ has: page.getByRole("radio") });
  expect(await byAi.count()).toBeGreaterThan(0);
  await expect(byAi.first().getByTestId("ai-reason")).toContainText("Looks right from the evidence.");
  // never in the comment box: the AI writes no feedback paragraph
  await expect(sheet.getByRole("textbox").filter({ hasText: /Good effort/ })).toHaveCount(0);

  // what the provider received: no names, no codes, no emails, no screenshots; the checker's answers went along
  const sent = sentNow();
  for (const pii of [student.fullName, student.code!, String(student.moodleUserId), student.email ?? "@students.example.test", "Grader Alpha", "grader.alpha@"]) {
    expect(sent.toLowerCase(), `sent ${pii}`).not.toContain(pii.toLowerCase());
  }
  expect(sent).toContain("id: ");
  expect(sent).toContain("checker's answer:");
  expect(sent).not.toContain("image_url");

  // the grader's own answer wins: change an AI-filled row, and Undo puts the AI's answer back (S43: like a checker row)
  // by position under All (keys carry quotes, so no attribute selector); the row stays put while its marker changes
  const rows = sheet.getByTestId("sheet-unit");
  const key = await byAi.first().getAttribute("data-unit-key");
  const target = rows.nth((await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-unit-key")))).indexOf(key));
  // centred, so the sticky submit footer does not cover it
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await target.getByTitle(`Key ${await target.getByRole("radio").count()}`).click();
  await expect(target.getByTestId("edited-note")).toContainText("edited · AI said");
  await target.getByRole("button", { name: /^Undo — back to the AI's answer/ }).click();
  await expect(target.getByTestId("ai-chip")).toBeVisible();
  await expect(page.getByTestId("draft-state")).toHaveText("Draft saved", { timeout: 10_000 });

  // reopening shows the kept run without asking the provider again
  writeFileSync(process.env.E2E_AI_LOG!, "");
  await page.reload();
  await expect(page.getByTestId("ai-panel").getByTestId("ai-result")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("ai-panel").getByTestId("ai-status")).toContainText(/filled [1-9]/);
  await expect(page.getByTestId("ai-panel").getByTestId("ai-landed")).toBeHidden();
  expect(sentNow()).toBe("");

  // Run again asks once more
  await page.getByTestId("ai-panel").getByTestId("ai-suggest").click();
  await expect.poll(() => sentNow().length, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.getByTestId("ai-panel").getByTestId("ai-suggest")).toHaveText(/Run again/, { timeout: 30_000 });
  await expect(page.getByTestId("ai-footnote")).toContainText("your usage:");
});

test("S41: the course's reference solutions are downloaded, matched to the task, and sent with the grading form's instructions — also on a task without checks", async ({ browser }) => {
  // the admin downloads the (fake) reference repository: the IAS0220 one by default
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/settings#reference");
  const course = admin.locator(`[data-testid="reference-course"][data-course-id="${demo.courseId}"]`);
  await expect(course.getByTestId("reference-url")).toHaveValue("https://github.com/Centre-for-Biorobotics/ias0220_mujoco");
  await course.getByTestId("reference-refresh").click();
  await expect(admin.getByTestId("reference-saved")).toContainText("Up to date: 5 files");
  await expect(course.getByTestId("reference-status")).toContainText("5 files · updated");

  // Task 2 matches its launch file by number
  await admin.goto(`/admin/tasks/${demo.tasks.t2.id}/settings`);
  const files = admin.getByTestId("reference-files");
  await expect(files.getByTestId("reference-files-mode")).toContainText("Matched automatically by the task's number: 1 file");
  await expect(files.getByRole("checkbox", { name: "launch/task2/task2.launch.py" })).toBeChecked();
  await expect(files.getByRole("checkbox", { name: "mujoco/my_robot.xml" })).not.toBeChecked();

  // a task without checks: the AI check runs on the files alone (no analysis), with the reference and the form's instructions
  const db = e2eDb();
  db.update(tasks).set({ specId: null }).where(eq(tasks.id, demo.tasks.t2.id)).run();
  try {
    const opened = new Set(db.select().from(analysisRuns).all().map((r) => r.submissionId));
    const mine = db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, demo.graders[0].id))).all();
    const graded = new Set(db.select().from(grades).where(eq(grades.taskId, demo.tasks.t2.id)).all().map((g) => g.studentId));
    const fresh = mine.find((a) => {
      const sub = db.select().from(submissions).where(and(eq(submissions.taskId, demo.tasks.t2.id), eq(submissions.studentId, a.studentId))).get();
      return sub && !opened.has(sub.id) && !graded.has(a.studentId);
    });
    expect(fresh, "an unopened student of Grader Alpha").toBeTruthy();
    writeFileSync(process.env.E2E_AI_LOG!, "");
    const page = await signIn(browser, "grader.alpha@example.test");
    await page.goto(`/review/${demo.tasks.t2.id}/${fresh!.studentId}`);
    const panel = page.getByTestId("ai-panel");
    await expect(panel.getByTestId("ai-result")).toBeVisible({ timeout: 45_000 });
    // S43: with no checker, the AI's answers are the sheet's auto answers — counted under Auto — verify, each with its reason
    const autoTab = page.getByRole("tab", { name: /^Auto — verify/ });
    await expect(autoTab).not.toHaveText(/verify\s*0$/);
    await autoTab.click();
    const aiRow = page.getByTestId("sheet-unit").filter({ has: page.getByTestId("ai-chip") }).first();
    await expect(aiRow.getByTestId("ai-reason")).toHaveText("AI · 77%: Looks right from the evidence.");
    const sent = readFileSync(process.env.E2E_AI_LOG!, "utf8");
    expect(sent).toContain("Reference solution (the teacher's; for comparison only)");
    expect(sent).toContain("REFERENCE_MARKER_T2");
    expect(sent).not.toContain("REFERENCE_MARKER_T3");
    expect(sent).toContain("Answer ONLY the rows that reading the files settles");
    expect(sent).not.toContain("checker's answer:");
    expect(db.select().from(analysisRuns).all().some((r) => !opened.has(r.submissionId))).toBe(false);
  } finally {
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, demo.tasks.t2.id)).run();
  }
});

test("S42: a private reference repository is read with the admin's access token, which is never shown again", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const course = () => admin.locator(`[data-testid="reference-course"][data-course-id="${demo.courseId}"]`);
  const saveLink = async (url: string) => {
    await admin.goto("/admin/settings#reference");
    await course().getByTestId("reference-url").fill(url);
    await course().getByRole("button", { name: /^Save link for/ }).click();
    await expect(admin.getByTestId("reference-saved")).toContainText("Saved.");
  };
  try {
    // without a token GitHub hides a private repository; the admin is told what to do
    await saveLink("https://github.com/Centre-for-Biorobotics/ias0220_private");
    await expect(course().getByTestId("reference-token-status")).toContainText("none");
    await course().getByTestId("reference-refresh").click();
    await expect(admin.locator("#reference").getByRole("alert").first()).toContainText("If it is private, save an access token");

    // a wrong token is refused by GitHub; the right one downloads the files at once
    const token = course().getByTestId("reference-token-input");
    await token.fill(`ghp_${"x".repeat(36)}`);
    await course().getByRole("button", { name: /^Save access token for/ }).click();
    await expect(admin.locator("#reference").getByRole("alert").first()).toContainText("refused the access token");
    await token.fill(FAKE_GITHUB_TOKEN);
    await course().getByRole("button", { name: /^Save access token for/ }).click();
    await expect(admin.getByTestId("reference-saved")).toContainText("Up to date: 5 files");
    await expect(course().getByTestId("reference-token-status")).toContainText("saved (it is never shown again)");
    await expect(course().getByTestId("reference-token-input")).toHaveValue("");
    expect(await admin.content()).not.toContain(FAKE_GITHUB_TOKEN);

    await course().getByTestId("reference-token-remove").click();
    await expect(admin.getByTestId("reference-saved")).toContainText("Token removed");
    await expect(course().getByTestId("reference-token-status")).toContainText("none");
  } finally {
    // the public default again, for the other specs
    await saveLink("https://github.com/Centre-for-Biorobotics/ias0220_mujoco");
    await course().getByTestId("reference-refresh").click();
    await expect(admin.getByTestId("reference-saved")).toContainText("Up to date: 5 files");
  }
});
