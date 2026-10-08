import { copyFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { makeAllocation } from "@/lib/allocation/testing/synthetic";
import { createInvite } from "@/lib/auth/invites";
import { aiKeys, allocations, grades, submissions, users } from "@/lib/db/schema";
import { submissionDir } from "@/lib/files/paths";
import { setEmailPref } from "@/lib/notify/prefs";
import { FAKE_GEMINI_KEY } from "../support/ai-constants";
import { closeContexts, newContext } from "../support/contexts";
import { e2eDb, prepareReview, seedCourse } from "../support/seed";
import { E2E_PASSWORD } from "../support/accounts";
import { DEMO, Recording } from "./recorder";

/**
 * Grader demo video (opt-in: DEMO=1, via e2e/demo/record.sh): joining by invite, then grading a synthetic student from
 * opening the files to resubmitting a returned grade. Every name, code, email and key is invented.
 */
test.skip(!DEMO, "demo recording: set DEMO=1 (e2e/demo/record.sh)");
// a missing element fails within a minute instead of waiting out the whole recording
test.use({ launchOptions: { slowMo: 400 }, actionTimeout: 60_000, navigationTimeout: 60_000 });
test.setTimeout(20 * 60_000);
test.afterEach(closeContexts);

const ROOT = path.resolve(__dirname, "../../../..");
const ALPHA = "grader.alpha@example.test";
const NEWCOMER = "grader.echo@example.test";
const ADMIN = "admin.bootstrap@example.test";

let demo: DemoCourse;
let invite: string;
/** Alpha's ungraded Task 2 student whose archive leaves several rows to a human (the AI's turn). */
let toGrade: DemoCourse["students"][number];
/** The Task 3.2 student with the .rar. */
let rarIndex: number;

/** Put a synthetic archive into a student's download cache, as if Moodle had served it. */
function cacheFile(taskId: number, studentIndex: number, source: string, name: string) {
  const db = e2eDb();
  const student = demo.students[studentIndex];
  const sub = db.select().from(submissions).where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, student.id))).get()!;
  const target = path.join(submissionDir(process.env.E2E_DATA_DIR!, taskId, student.moodleUserId!, sub.versionHash!), name);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
  db.update(submissions).set({ files: [{ name, size: statSync(target).size, mime: "application/octet-stream" }] }).where(eq(submissions.id, sub.id)).run();
}

test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo, []); // Students 01, 09 and 17 hand in the same archive: a copy group
  const db = e2eDb();
  const alpha = demo.graders[0];
  db.delete(aiKeys).where(eq(aiKeys.userId, alpha.id)).run();
  // a Task 3.2 student who handed in a .rar — one Alpha never graded, so no rotation warning comes first
  const gradedByAlpha = new Set(db.select().from(grades).where(eq(grades.graderId, alpha.id)).all().map((g) => g.studentId));
  rarIndex = demo.students.findIndex((s) => !gradedByAlpha.has(s.id));
  makeAllocation(db, demo.tasks.t32.id, demo.students[rarIndex].id, alpha.id);
  cacheFile(demo.tasks.t32.id, rarIndex, path.join(ROOT, "apps/web/src/lib/files/fixtures/ok.rar"), "solution.rar");
  const mine = db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, alpha.id))).all();
  const graded = new Set(db.select().from(grades).where(and(eq(grades.taskId, demo.tasks.t2.id), eq(grades.isCurrent, true))).all().map((g) => g.studentId));
  toGrade = mine.map((a) => demo.students.find((s) => s.id === a.studentId)!).find((s) => demo.students.indexOf(s) % 8 === 4 && !graded.has(s.id))!;
  const { link } = createInvite(db, { id: demo.admin.id, role: "admin" }, { role: "grader", boundEmail: NEWCOMER });
  invite = `/invite/${link.split("/invite/")[1]}`;
});
test.afterAll(() => {
  const db = e2eDb();
  const alpha = db.select().from(users).where(eq(users.email, ALPHA)).get()!;
  setEmailPref(db, alpha.id, "assigned", true);
  db.update(users).set({ textSize: "m", codeZoom: 100 }).where(eq(users.id, alpha.id)).run();
});

async function devSignIn(page: Page, email: string) {
  await page.getByLabel("Or type any email").pressSequentially(email, { delay: 30 });
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Answer every row the "Needs you" tab still lists (first option / a short comment). */
async function answerNeedsYou(sheet: Locator) {
  await sheet.getByRole("tab", { name: /Needs you/ }).click();
  const panel = sheet.getByRole("tabpanel");
  // a criterion can hold several questions: answer each unanswered one (its first option)
  const open = panel.getByRole("radiogroup").filter({ hasNot: sheet.page().locator(':checked, [aria-checked="true"]') });
  for (let i = 0; i < 40 && (await open.count()) > 0; i++) {
    const group = open.first();
    // centred, so the sticky submit footer does not cover it; the visible option label takes the click
    await group.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await group.getByTitle("Key 1").click();
  }
  const comment = panel.getByRole("textbox", { name: /Comments to the student/ });
  if ((await comment.count()) > 0 && !(await comment.inputValue())) await comment.pressSequentially("Good work — check the timer period next time.", { delay: 15 });
}

/** The reviewing admin returns the grade with a note (off camera). */
async function adminReturns(browser: Browser, student: DemoCourse["students"][number]) {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(ADMIN);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await page.goto(`/admin/review?task=${demo.tasks.t2.id}`);
  await page.locator(`[data-testid=review-row][data-student="${student.fullName}"]`).getByRole("link", { name: student.fullName }).click();
  await page.getByTestId("return-button").click();
  await page.getByLabel("Note for the grader").fill("Please re-check the wheel rows and add a sentence to the comment.");
  await page.getByTestId("confirm-return").click();
  await expect(page).toHaveURL(/\/admin\/review/);
  await page.context().close();
}

test("grader demo", async ({ browser }) => {
  const rec = await Recording.start(browser, "grader");
  const page = rec.page;
  const t2 = demo.tasks.t2.id;

  await page.goto(invite);
  await rec.step("1. Open the invite link from the admin's email");
  await expect(page.getByRole("heading", { name: "Grader" })).toBeVisible();
  await rec.read(3500);
  await rec.step("1. Type your name and choose a password: that creates your account");
  await page.getByLabel("Full name").pressSequentially("New Grader", { delay: 30 });
  await page.getByLabel("Password", { exact: true }).pressSequentially(E2E_PASSWORD, { delay: 20 });
  await page.getByLabel("Confirm password").pressSequentially(E2E_PASSWORD, { delay: 20 });
  await page.getByRole("button", { name: "Create account and sign in" }).click();
  await expect(page).toHaveURL(/\/welcome/);
  await rec.read(3000);
  await page.getByTestId("welcome-continue").click();
  await expect(page).toHaveURL(/\/queue/);
  await rec.read(3500);
  await rec.step("You're in. A new grader has no students yet — we continue as Grader Alpha, who has some");
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  await devSignIn(page, ALPHA);

  await rec.visit(`/queue/${t2}`, page.getByRole("heading", { name: "My queue · Task 2" }), "2. My queue: your students for the task, what is left and what is done");
  await rec.read(5000);

  const first = demo.students[0];
  await page.locator(`[data-testid=queue-row][data-student="${first.fullName}"]`).getByRole("link").first().click();
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 60_000 });
  await rec.step("3. Open a student: the files appear at once and the automatic checks run");
  await rec.read(3500);
  // the copy pop-up comes back in step 4, from the file itself
  const popup = page.getByTestId("copy-popup");
  if (await popup.isVisible()) await popup.getByRole("button", { name: "Dismiss" }).click();
  await rec.step("3. The code from the package, with the check results next to it");
  await page.getByRole("tree", { name: "Submission files" }).getByText("random_walker.py").first().click();
  await rec.read(4500);
  const tree = page.getByRole("complementary", { name: "Files" });
  await rec.visit(`/review/${demo.tasks.t32.id}/${demo.students[rarIndex].id}`, tree.getByText("walker.py"), "3. Archives can be .zip or .rar — a .rar opens the same way");
  await tree.getByText("walker.py").click();
  await rec.read(4000);

  await page.goto(`/review/${t2}/${first.id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("tree", { name: "Submission files" }).getByText("random_walker.py").first().click();
  await expect(page.getByTestId("copy-notice")).toBeVisible();
  await rec.step("4. Possible copying: copied lines are highlighted — the checker only points, you decide");
  await rec.read(3500);
  await page.locator('[data-line="20"]').hover();
  await expect(page.getByTestId("section-popover")).toBeVisible();
  await rec.read(3500);
  await page.getByTestId("compare-section").click();
  await rec.step("4. Compare side by side: the matching lines are highlighted per student");
  await expect(page.getByTestId("compare-dialog").getByTestId("compare-column").first()).toBeVisible();
  await rec.read(5000);
  await page.keyboard.press("Escape");

  await rec.visit(`/review/${t2}/${toGrade.id}`, page.getByTestId("report-checks"), "5. The grading sheet: the checks pre-fill what they can; “Needs you” lists the rest");
  const sheet = page.getByTestId("grading-sheet");
  await sheet.getByRole("tab", { name: /Needs you/ }).click();
  await rec.read(4000);

  await rec.step("6. Optional AI suggestions: get a free Google Gemini key in one click…");
  const panel = page.getByTestId("ai-panel");
  await panel.scrollIntoViewIfNeeded();
  await expect(panel.getByTestId("quick-key-setup")).toBeVisible();
  await rec.read(4000);
  await rec.step("6. …paste it: it is tested and saved for you (this demo uses a fake key and a fake AI)");
  const key = panel.getByTestId("quick-key-input");
  await key.fill(FAKE_GEMINI_KEY);
  await key.dispatchEvent("paste");
  await expect(panel.getByTestId("ai-suggest")).toBeVisible({ timeout: 30_000 });
  await rec.read(2500);
  await rec.step("6. The AI check runs on its own: it fills the rows that need you and cross-checks the checker's answers — names and codes are removed first");
  await expect(page.getByTestId("ai-result")).toBeVisible({ timeout: 30_000 });
  await rec.read(4000);
  await rec.step("6. Rows the AI answered are marked “AI” with its reason — you verify each one; Run again asks once more");
  await sheet.getByRole("tab", { name: /^All/ }).click();
  await rec.read(3500);

  await rec.step("6. Then answer what is left yourself, and write the comment to the student");
  await answerNeedsYou(sheet);
  await rec.read(3000);

  await rec.step("7. Submit for review: check the summary, then confirm — the reviewing admin approves it");
  await sheet.getByTestId("sheet-submit").click();
  const summary = page.getByTestId("submit-summary");
  await expect(summary).toBeVisible();
  await rec.read(4000);
  await summary.getByTestId("confirm-submit").click();
  await expect(page.getByTestId("review-status")).toHaveText("Waiting for review", { timeout: 15_000 });
  await rec.read(3000);

  await adminReturns(browser, toGrade);
  await rec.visit(`/queue/${t2}`, page.getByTestId("returned-notes"), "8. The admin returned it with a note: it is marked in your queue");
  await rec.read(4500);
  await rec.visit(`/review/${t2}/${toGrade.id}`, page.getByTestId("returned-banner"), "8. Fix it and resubmit");
  await rec.read(3500);
  await page.getByRole("button", { name: "Edit & resubmit" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Edit & resubmit" }).click();
  await sheet.getByRole("tab", { name: /^All/ }).click();
  const comment = sheet.getByRole("textbox", { name: /Comments to the student/ });
  await comment.scrollIntoViewIfNeeded();
  await comment.pressSequentially(" The wheel rows are re-checked.", { delay: 20 });
  await sheet.getByTestId("sheet-submit").click();
  await page.getByTestId("confirm-submit").click();
  await expect(page.getByTestId("review-status")).toHaveText("Waiting for review", { timeout: 15_000 });
  await rec.read(3000);

  await page.getByTestId("notifications-bell").click();
  await expect(page).toHaveURL(/\/notifications/);
  await rec.step("9. Notifications: new students, returned grades and reminders, in one place");
  await rec.read(5000);

  const box = page.getByLabel(/Students assigned to me/);
  await rec.visit("/profile", box, "10. Profile: choose which emails you get…");
  await box.scrollIntoViewIfNeeded();
  await rec.read(2500);
  await box.uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await rec.read(2500);
  await rec.step("10. …and the text size: Small, Medium or Large, saved to your account");
  await page.getByTestId("appearance").scrollIntoViewIfNeeded();
  await page.getByTestId("text-size-l").click();
  await rec.read(3500);
  await page.getByTestId("text-size-m").click();
  await rec.read(2000);

  await rec.step("That's it. Sign out from the account menu.");
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  await rec.read(2500);
  await rec.finish();
});
