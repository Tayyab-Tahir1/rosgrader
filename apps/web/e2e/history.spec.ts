import path from "node:path";
import ExcelJS from "exceljs";
import { type Browser, expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { TASK_COLUMNS } from "@/lib/excel/types";
import { acceptInvite, skipWelcome } from "./support/accounts";
import { closeContexts, newContext } from "./support/contexts";
import { eq } from "drizzle-orm";
import { assignFixtureRubric } from "@/lib/grades/testing/rubric";
import { students } from "@/lib/db/schema";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * S19 on a synthetic course and workbook: a grader without an account ("Dimitris") is kept as pending on import,
 * invited by name, and their rows move to them on first sign-in. Opt-in captures: SCREENSHOTS=1 S19_SCREENS_DIR=<dir>.
 */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
});
test.afterEach(closeContexts);

const SHOTS = process.env.SCREENSHOTS ? process.env.S19_SCREENS_DIR : undefined;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

/** Capture at 1440 and 390 when SCREENSHOTS is set (synthetic data only). */
async function capture(page: Page, name: string) {
  if (!SHOTS) return;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: path.join(SHOTS, `s19-${name}-${width}.png`), animations: "disabled", fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function workbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Task3.1");
  ws.addRow([...TASK_COLUMNS]);
  const [s1, s2, s3, s4] = demo.students;
  ws.addRow(["Student", s1.lastName, s1.code, "Yes", "Dimitris", "x", "kept from the workbook"]);
  ws.addRow(["Student", s2.lastName, s2.code, "Yes", "Dimitris", "", ""]);
  ws.addRow(["Student", s3.lastName, s3.code, "No", "Dimitris", "", ""]);
  ws.addRow(["Student", s4.lastName, s4.code, "Yes", "Grader Delta", "", ""]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test("1. upload, dry run shows pending “Dimitris”, apply keeps their rows", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/import-export");
  // the page also has the responses-sheet upload (S26): stay inside the workbook section
  const workbookImport = admin.getByRole("region", { name: /Import workbook/ });
  await workbookImport.locator('input[type="file"]').setInputFiles({ name: "Grading.xlsx", mimeType: XLSX, buffer: await workbook() });
  await workbookImport.getByRole("button", { name: "Dry run" }).click();
  const summary = admin.getByTestId("import-summary");
  await expect(summary).toContainText("Dry run — nothing was written.");
  await expect(summary.getByRole("list", { name: "Graders without an account" })).toContainText("Kept for Dimitris until they join (3 students across 1 task)");
  await capture(admin, "import-dry-run");
  // an Apply whose Replace choice differs from the dry run's is refused (nothing written)
  const mismatch = await admin.request.post("/admin/import-export/xlsx", {
    headers: { origin: new URL(admin.url()).origin },
    multipart: {
      file: { name: "Grading.xlsx", mimeType: XLSX, buffer: await workbook() },
      mode: "apply",
      courseId: String(demo.courseId),
      overwrite: "on",
      dryRunOverwrite: "off",
    },
  });
  expect(mismatch.status()).toBe(409);
  await workbookImport.getByRole("button", { name: "Apply" }).click();
  await expect(summary).toContainText("3 rows kept for graders without an account");
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  await expect(admin.getByTestId("unjoined-history")).toContainText("imported history with Dimitris, not yet joined");
});

test("2. Students shows the codes with their source, filters and the inline edit", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/students");
  const table = admin.getByRole("table", { name: "Students" });
  await expect(table).toContainText(demo.students[0].code!);
  await expect(table).toContainText("Moodle");
  await capture(admin, "students");

  const filters = admin.getByRole("navigation", { name: "Filter students" });
  await filters.getByRole("link", { name: /Missing code/ }).click();
  await expect(admin).toHaveURL(/filter=missing/);
  await filters.getByRole("link", { name: /^All/ }).click();
  await expect(admin).toHaveURL(/\/admin\/students$/);

  const code = String(100000 + (Date.now() % 800000));
  await admin.getByRole("button", { name: `Edit code of ${demo.students[5].fullName}` }).click();
  const input = admin.getByLabel(`Student code of ${demo.students[5].fullName}`);
  await input.fill(code);
  await capture(admin, "students-edit");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(table).toContainText(code);
  await expect(table.getByRole("row", { name: new RegExp(demo.students[5].fullName) })).toContainText("manual");
});

let link = "";

test("3. invite as “Dimitris” and accept with a name and password", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/users");
  // Sign in with Microsoft is not configured in this run: no UPN to set
  await expect(admin.getByRole("button", { name: "Set UPN" })).toHaveCount(0);
  await admin.getByRole("button", { name: "Invite" }).click();
  await admin.getByRole("radio", { name: /send the link myself/ }).check();
  // S33: every invite is for an email; they accept with their name and a password
  await admin.getByLabel(/Their email/).fill("dimitris.excel@example.test");
  await admin.getByLabel(/This person is/).selectOption({ label: "Dimitris" });
  await capture(admin, "invite-form");
  await admin.getByRole("button", { name: "Create grader invite link" }).click();
  link = await admin.getByTestId("invite-link").inputValue();
  expect(link).toMatch(/\/invite\//);

  const page = await (await newContext(browser)).newPage();
  await page.goto(link);
  // the accept form starts with the workbook name the admin picked
  await expect(page.getByLabel("Full name")).toHaveValue("Dimitris");
  await acceptInvite(page, link, { name: "Dimitris Excel" });
  await skipWelcome(page);
  await expect(page).toHaveURL(/\/queue$/);
});

test("4. the new grader's queue holds the moved rows; the timeline names Dimitris", async ({ browser }) => {
  const grader = await signIn(browser, "dimitris.excel@example.test");
  await grader.goto(`/queue/${demo.tasks.t31.id}`);
  await expect(grader.getByTestId("queue-row")).toHaveCount(3);

  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/students/${demo.students[0].id}`);
  await expect(admin.getByText("Marked done by Dimitris Excel (imported workbook) — “kept from the workbook”")).toBeVisible();
  await admin.goto("/admin/users");
  await expect(admin.getByTestId("user-row-dimitris.excel@example.test")).toContainText("Dimitris");
});

test("5. a student without a code: the review page says why Save is blocked; admins get a link to the code edit", async ({ browser }) => {
  const target = demo.students[4]; // submitted Task 3.2
  const db = e2eDb();
  assignFixtureRubric(db, { id: demo.admin.id, role: "admin" }, demo.tasks.t32.id, "task-2"); // a sheet with a student-code field
  db.update(students).set({ code: null, codeSource: null }).where(eq(students.id, target.id)).run();
  const admin = await signIn(browser, "admin.bootstrap@example.test");

  // a task without a sheet asks for no code: no notice
  await admin.goto(`/review/${demo.tasks.t31.id}/${target.id}`);
  await expect(admin.getByRole("heading", { name: target.fullName })).toBeVisible();
  await expect(admin.getByTestId("no-code-notice")).toHaveCount(0);

  await admin.goto(`/review/${demo.tasks.t32.id}/${target.id}`);
  const notice = admin.getByTestId("no-code-notice");
  await expect(notice).toContainText("No student code yet — an admin must fill it in Admin → Students before this grade can be saved");
  await notice.getByRole("link", { name: "Fill it in" }).click();
  await expect(admin).toHaveURL(/\/admin\/students\?filter=missing/);
  await expect(admin.getByRole("button", { name: `Edit code of ${target.fullName}` })).toBeVisible();
});
