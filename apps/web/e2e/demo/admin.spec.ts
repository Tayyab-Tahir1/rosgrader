import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { tasks, users } from "@/lib/db/schema";
import { TASK_COLUMNS } from "@/lib/excel/types";
import { moodleTokenLink } from "../support/moodle-link";
import { approveTaskGrades, disconnectMoodle, e2eDb, gradeForScreens, prepareReview, seedCourse } from "../support/seed";
import { DEMO, Recording } from "./recorder";

/**
 * Admin demo video (opt-in: DEMO=1, via e2e/demo/record.sh): a synthetic course from sign-in to publishing a dry run.
 * Every name, code and email is invented (Student 01…24, Grader Alpha…Delta, Grader Echo, *.example.test).
 */
test.skip(!DEMO, "demo recording: set DEMO=1 (e2e/demo/record.sh)");
// a missing element fails within a minute instead of waiting out the whole recording
test.use({ launchOptions: { slowMo: 400 }, actionTimeout: 60_000, navigationTimeout: 60_000 });
test.setTimeout(20 * 60_000);

const ADMIN = "admin.bootstrap@example.test";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PENDING = "Grader Echo";
const formLink = (name: string) => `https://docs.google.com/forms/d/e/${JSON.parse(readFileSync(path.resolve(process.cwd(), "../../fixtures/forms", `${name}.json`), "utf8")).formId}/viewform`;

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo, []);
  const db = e2eDb();
  // two Task 2 grades waiting for the review step, and an approved Task 1 ready to publish (dry run)
  gradeForScreens(demo, 15);
  gradeForScreens(demo, 18);
  db.update(tasks).set({ assignId: 7_000_000 + demo.tasks.t1.id }).where(eq(tasks.id, demo.tasks.t1.id)).run();
  approveTaskGrades(demo.tasks.t1.id, demo.admin.id);
  writeFileSync(path.join(process.env.E2E_DATA_DIR!, "e2e-disk.json"), JSON.stringify({ usedPercent: 42 }));
});
test.afterAll(() => {
  // leave the shared e2e database as the other specs expect it
  disconnectMoodle([demo.admin.id]);
  e2eDb().update(users).set({ textSize: "m", codeZoom: 100 }).where(eq(users.email, ADMIN)).run();
});

/** The workbook an admin kept before ROSGrader: Task 3.1 rows, three of them by a grader who has no account yet. */
async function workbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Task3.1");
  ws.addRow([...TASK_COLUMNS]);
  const [s1, s2, s3, s4] = demo.students;
  ws.addRow(["Student", s1.lastName, s1.code, "Yes", PENDING, "x", "kept from the workbook"]);
  ws.addRow(["Student", s2.lastName, s2.code, "Yes", PENDING, "", ""]);
  ws.addRow(["Student", s3.lastName, s3.code, "No", PENDING, "", ""]);
  ws.addRow(["Student", s4.lastName, s4.code, "Yes", "Grader Delta", "", ""]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const scrollTo = (page: Page, testId: string) => page.getByTestId(testId).first().scrollIntoViewIfNeeded();

test("admin demo", async ({ browser }) => {
  const rec = await Recording.start(browser, "admin");
  const page = rec.page;
  const t1 = demo.tasks.t1.id;
  const t2 = demo.tasks.t2.id;
  const t31 = demo.tasks.t31.id;
  const t32 = demo.tasks.t32.id;

  await page.goto("/login");
  await rec.step("1. Sign in — invited people only; here the development sign-in with a synthetic admin");
  await page.getByLabel("Or type any email").pressSequentially(ADMIN, { delay: 30 });
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/overview/);
  await rec.step("1. The Overview: every student × task at a glance (all names here are invented)");
  await expect(page.getByTestId("matrix-row").first()).toBeVisible();
  await rec.read(4000);
  await page.getByLabel("Find a student").fill("Student 07");
  await page.getByRole("button", { name: "Apply" }).click();
  await rec.read(3000);

  await rec.visit("/admin/moodle", page.getByTestId("moodle-status"), "2. Connect Moodle: open the launch link, then paste the token link it gives you");
  await expect(page.getByTestId("moodle-status")).toHaveText(/Not connected/);
  await rec.read(2500);
  const launch = await page.getByTestId("moodle-launch-link").getAttribute("href");
  await page.getByLabel("Moodle token link").fill(await moodleTokenLink(launch!, ADMIN));
  await page.getByRole("button", { name: "Connect Moodle" }).click();
  await expect(page.getByTestId("moodle-connection")).toBeVisible();
  await rec.read(3500);
  await rec.visit("/admin/tasks", page.getByTestId("task-row").first(), "2. Tasks & courses: the course's tasks, synced from Moodle");
  await rec.read(4500);

  await rec.visit(`/admin/tasks/${t32}/settings`, page.getByLabel("Google Form link"), "3. Load the grading sheet: paste the Google Form link of the task");
  await page.getByLabel("Google Form link").fill(formLink("task-2"));
  await page.getByTestId("load-sheet").click();
  await expect(page.getByTestId("sheet-ok")).toContainText("Loaded v1");
  await rec.read(3000);
  await rec.step("3. Set the points: quick fill gives every row of a section the same points");
  await page.getByTestId("sheet-panel").getByRole("link", { name: "Set the points" }).click();
  await page.getByTestId("new-version").click();
  const fill = page.getByTestId("quick-fill").first();
  await fill.scrollIntoViewIfNeeded();
  await fill.getByRole("spinbutton").fill("2");
  await fill.getByRole("button", { name: "Fill" }).click();
  await expect(page.getByTestId("sheet-max")).toContainText(/Maximum \d+ points/);
  await expect(page.getByTestId("save-state")).toContainText(/Saved|All changes saved/, { timeout: 20_000 });
  await rec.read(3000);
  await page.getByTestId("publish").click();
  await page.getByTestId("use-now").click();
  await expect(page.getByText(/Now grading .* with v2\./)).toBeVisible();
  await rec.read(3000);

  await rec.visit("/admin/import-export", page.getByRole("button", { name: "Dry run" }), "4. Import the Excel workbook you kept so far: a dry run first — nothing is written");
  await page.locator('input[type="file"]').setInputFiles({ name: "Grading.xlsx", mimeType: XLSX, buffer: await workbook() });
  await page.getByRole("button", { name: "Dry run" }).click();
  const summary = page.getByTestId("import-summary");
  await expect(summary).toContainText("Dry run — nothing was written.");
  await summary.scrollIntoViewIfNeeded();
  await rec.read(5000);
  await rec.step(`4. Apply: rows by “${PENDING}”, who has no account yet, are kept for them until they join`);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(summary).toContainText("rows kept for graders without an account");
  await rec.read(4500);

  await rec.visit("/admin/students", page.getByRole("table", { name: "Students" }), "5. Students: codes from Moodle, the workbook or entered by hand; “Missing code” lists the gaps");
  await rec.read(3500);
  const filters = page.getByRole("navigation", { name: "Filter students" });
  await filters.getByRole("link", { name: /Missing code/ }).click();
  await rec.read(3000);
  await filters.getByRole("link", { name: /^All/ }).click();
  await rec.read(2000);

  await rec.visit("/admin/users", page.getByRole("button", { name: "Invite" }), `6. Invite a grader — and say they are “${PENDING}” from the workbook`);
  await page.getByRole("button", { name: "Invite" }).click();
  await page.getByRole("radio", { name: /send the link myself/ }).check();
  await page.getByLabel(/Their email/).pressSequentially("new.grader.demo@example.test", { delay: 20 });
  await page.getByLabel(/This person is/).selectOption({ label: PENDING });
  await rec.read(2500);
  await page.getByRole("button", { name: "Create grader invite link" }).click();
  await expect(page.getByTestId("invite-link")).toBeVisible();
  await rec.read(4000);
  await page.keyboard.press("Escape");

  await rec.visit(`/admin/tasks/${t31}/allocation`, page.getByRole("button", { name: /^Distribute/ }).first(), "7. Distribute students fairly among the graders: preview first, then apply");
  // after the workbook import some students are assigned already: the button reads "Distribute new"
  await page.getByRole("button", { name: /^Distribute/ }).first().click();
  const preview = page.getByTestId("distribution-preview");
  await expect(preview.getByTestId("preview-summary")).toBeVisible();
  await rec.read(4000);
  await preview.getByRole("button", { name: /Apply · assign/ }).click();
  await expect(page.getByTestId("board-row").first()).toBeVisible();
  await rec.read(3500);
  await rec.visit("/admin/outbox", page.getByTestId("outbox-row").first(), "7. The outbox: every email the app sends (in safe mode most are held back)");
  await rec.read(4500);
  await rec.visit("/notifications", page.getByRole("main"), "7. Notifications: the bell shows what happened while you were away");
  await rec.read(3500);

  await rec.visit(`/admin/review?task=${t2}`, page.getByTestId("reviewer-line"), "8. Review: grades wait for the reviewing admin — return one with a note…");
  await rec.read(3000);
  const toReturn = demo.students[15].fullName;
  await page.locator(`[data-testid=review-row][data-student="${toReturn}"]`).getByRole("link", { name: toReturn }).click();
  await expect(page.getByTestId("return-button")).toBeVisible({ timeout: 45_000 });
  await rec.read(3000);
  await page.getByTestId("return-button").click();
  await page.getByLabel("Note for the grader").pressSequentially("Please re-check the wheel rows.", { delay: 25 });
  await page.getByTestId("confirm-return").click();
  await rec.read(2500);
  await rec.visit(`/review/${t2}/${demo.students[18].id}?review=1&tab=to_review&task=${t2}`, page.getByTestId("approve-button"), "8. …and approve one: only approved grades can be published");
  await rec.read(2500);
  await page.getByTestId("approve-button").click();
  await rec.read(3000);

  await rec.visit(`/admin/tasks/${t1}/publish`, page.getByTestId("publish-dry-run-note"), "9. Publish to Moodle — in safe mode only as a dry run: nothing is sent to Moodle or students");
  await expect(page.getByTestId("publish-dry-run-note")).toContainText("Dry run");
  await rec.read(4000);
  await page.getByTestId("publish-dry-run").click();
  await expect(page.getByTestId("publish-result")).toContainText("Dry run");
  await scrollTo(page, "publish-result");
  await rec.read(4500);

  await rec.visit("/admin/storage", page.getByTestId("usage-submissions"), "10. Storage: what the submissions, media and backups take, and a cleanup button");
  await rec.read(4500);

  await page.goto("/profile");
  await page.getByTestId("appearance").scrollIntoViewIfNeeded();
  await rec.step("11. Text size: Small, Medium or Large — saved to your account");
  await page.getByTestId("text-size-l").click();
  await rec.read(3000);
  await page.getByTestId("text-size-m").click();
  await rec.read(1500);
  await page.goto(`/review/${t2}/${demo.students[1].id}?view=1`);
  await page.getByRole("tree", { name: "Submission files" }).getByText("random_walker.py").first().click({ timeout: 45_000 });
  const zoom = page.getByTestId("code-zoom").first();
  await expect(zoom).toBeVisible({ timeout: 45_000 });
  await rec.step("11. Code zoom: separate from the text size — A− / A+ in any code viewer (or Ctrl/Cmd + and −)");
  await rec.read(2000);
  for (let i = 0; i < 3; i += 1) await zoom.getByTestId("code-zoom-in").click();
  await rec.read(3000);
  await zoom.getByTestId("code-zoom-reset").click();
  await rec.read(1500);

  await rec.step("That's the admin side. Sign out from the account menu.");
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  await rec.read(2500);
  await rec.finish();
});
