import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { closeContexts, newContext } from "./support/contexts";
import { FAKE_AI_KEY, FAKE_AI_PORT } from "./support/ai-constants";
import { and, eq } from "drizzle-orm";
import { allocations, grades } from "@/lib/db/schema";
import { e2eDb, prepareReview, seedCourse } from "./support/seed";

/** AI assistance (BYOK): guided key setup on the profile, then suggestions on a "needs you" row — accepted by a click. */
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

const count = async (tab: Locator) => Number(((await tab.textContent()) ?? "").match(/\d+/)?.[0] ?? "0");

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

test("suggestions for a needs-you row: shown on a click, never pre-selected, accepted with one click; no personal data is sent", async ({ browser }) => {
  const page = await signIn(browser, "grader.alpha@example.test");
  // a student of Grader Alpha whose synthetic archive ("param-topic") leaves several rows to a human, still ungraded
  const db = e2eDb();
  const mine = db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, demo.graders[0].id))).all();
  const graded = new Set(db.select().from(grades).where(and(eq(grades.taskId, demo.tasks.t2.id), eq(grades.isCurrent, true))).all().map((g) => g.studentId));
  const student = mine
    .map((a) => demo.students.find((s) => s.id === a.studentId)!)
    .find((s) => demo.students.indexOf(s) % 8 === 4 && !graded.has(s.id))!;
  expect(student, "a param-topic student of Grader Alpha").toBeTruthy();
  await page.goto(`/review/${demo.tasks.t2.id}/${student.id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  const sheet = page.getByTestId("grading-sheet");
  const needs = sheet.getByRole("tab", { name: /Needs you/ });
  const before = await count(needs);
  expect(before).toBeGreaterThan(0);

  // never automatic: nothing is asked until the button is pressed
  const panel = page.getByTestId("ai-panel");
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("ai-suggestion")).toHaveCount(0);
  await panel.getByTestId("ai-suggest").click();
  await expect(page.getByTestId("ai-result")).toBeVisible({ timeout: 30_000 });
  const suggestions = page.getByTestId("ai-suggestion");
  expect(await suggestions.count()).toBeGreaterThan(0);
  // never pre-selected: the needs-you count is unchanged
  expect(await count(needs)).toBe(before);
  await expect(page.getByTestId("ai-footnote")).toContainText("1 unusable suggestion ignored");
  await expect(page.getByTestId("ai-footnote")).toContainText("names, emails and codes are removed");

  // one click accepts one suggestion → that row is answered
  const first = suggestions.first();
  const option = (await first.getByTestId("ai-option").textContent())!.trim();
  await first.getByTestId("ai-accept").click();
  await expect(first.getByTestId("ai-accept")).toHaveText(/Accepted/);
  await expect.poll(() => count(needs)).toBe(before - 1);
  await sheet.getByRole("tab", { name: /^All/ }).click();
  await expect(sheet.getByRole("radio", { name: option, exact: true }).first()).toBeChecked();

  // the narrative goes into the editable comment field
  await page.getByTestId("ai-use-narrative").click();
  await expect(sheet.getByRole("textbox").filter({ hasText: /Good effort on the package structure/ }).first()).toBeVisible();

  // what the provider received: no names, no codes, no emails
  const sent = readFileSync(process.env.E2E_AI_LOG!, "utf8");
  for (const pii of [student.fullName, student.code!, String(student.moodleUserId), student.email ?? "@students.example.test", "Grader Alpha", "grader.alpha@"]) {
    expect(sent.toLowerCase(), `sent ${pii}`).not.toContain(pii.toLowerCase());
  }
  expect(sent).toContain("id: ");
  await expect(page.getByTestId("ai-footnote")).toContainText("your usage:");
});
