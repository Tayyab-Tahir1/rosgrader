import ExcelJS from "exceljs";
import { type Browser, expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { TASK_COLUMNS } from "@/lib/excel/types";
import { seedCourse } from "./support/seed";
import { closeContexts, newContext } from "./support/contexts";

/** Admin screens on a synthetic course: overview, graders, timeline, tasks config, import/export, similarity, audit. */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
});

test.afterEach(closeContexts);

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser, { acceptDownloads: true })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("every admin screen renders for admins without console errors, and none for graders", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const errors: string[] = [];
  admin.on("pageerror", (e) => errors.push(String(e)));
  admin.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const t2 = demo.tasks.t2.id;
  const routes: [string, string][] = [
    ["/admin/overview", "Course overview"],
    ["/admin/allocation", "Allocation"],
    [`/admin/tasks/${t2}/submissions`, "Submissions · Task 2"],
    [`/admin/tasks/${t2}/allocation`, "Allocation · Task 2"],
    ["/admin/tasks", "Tasks & courses"],
    [`/admin/tasks/${t2}/settings`, "Settings · Task 2"],
    ["/admin/graders", "Graders"],
    ["/admin/students", "Students"],
    [`/admin/students/${demo.students[0].id}`, "Student 01"],
    [`/admin/similarity/${t2}`, "Similarity · Task 2"],
    ["/admin/import-export", "Import/Export"],
    ["/admin/audit", "Audit log"],
  ];
  for (const [url, heading] of routes) {
    await admin.goto(url);
    await expect(admin.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
  expect(errors).toEqual([]);

  const grader = await signIn(browser, "grader.charlie@example.test");
  for (const [url] of routes) {
    await grader.goto(url);
    await expect(grader).toHaveURL(/\/queue$/);
  }
});

test("overview shows the matrix with per-task progress and filters", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/overview");
  await expect(admin.getByTestId("matrix-row")).toHaveCount(24);
  await expect(admin.getByTestId("auto-agreement").first()).toContainText("auto agreement");
  await admin.getByLabel("Find a student").fill("Student 07");
  await admin.getByRole("button", { name: "Apply" }).click();
  await expect(admin.getByTestId("matrix-row")).toHaveCount(1);
  await admin.getByRole("link", { name: "Student 07" }).click();
  await expect(admin.getByRole("heading", { level: 1, name: "Student 07" })).toBeVisible();
  await expect(admin.getByTestId("timeline-task").first()).toContainText("Graded by");
});

test("graders page lists every active user's workload", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/graders");
  const alpha = admin.getByTestId("grader-row").filter({ hasText: "Grader Alpha" });
  await expect(alpha).toBeVisible();
  await expect(admin.getByTestId("grader-row").filter({ hasText: "Admin Bootstrap" })).toContainText("admin");
});

test("task links are validated and saved; settings change the similarity thresholds", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/tasks/${demo.tasks.t2.id}/settings`);
  await admin.getByLabel("Google Form link").fill("https://evil.example/forms/abc");
  await admin.getByRole("button", { name: "Save links" }).click();
  await expect(admin.getByText(/^Only Google Forms links/)).toBeVisible();
  await admin.getByLabel("Google Form link").fill("https://docs.google.com/forms/d/e/1FAIpQLSsynthetic/viewform");
  await admin.getByLabel("Responses sheet (link or id)").fill("https://docs.google.com/spreadsheets/d/1SyntheticSheetId0123456789abcdef/edit");
  await admin.getByLabel("Check spec").fill("task-2");
  await admin.getByRole("button", { name: "Save links" }).click();
  await expect(admin.getByText("Links saved.")).toBeVisible();

  await admin.getByLabel("Flag at").fill("0.9");
  await admin.getByLabel("Strong at").fill("0.95");
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByText("Settings saved.")).toBeVisible();
  await admin.goto(`/admin/similarity/${demo.tasks.t2.id}`);
  await expect(admin.getByTestId("similarity-pair")).toHaveCount(0);
  await admin.getByLabel("Flag at").fill("0.5");
  await admin.getByLabel("Strong at").fill("0.8");
  await admin.getByRole("button", { name: "Save thresholds" }).click();
  await expect(admin.getByTestId("similarity-pair").first()).toContainText("86%");
  await expect(admin.getByTestId("similarity-pair").first()).toContainText("Grader Alpha");

  await admin.goto("/admin/tasks");
  await expect(admin.getByTestId("task-row").filter({ hasText: "Task 2" })).toContainText("task-2");
  await admin.goto("/admin/audit?area=task");
  await expect(admin.getByTestId("audit-row").first()).toContainText("task.");
});

test("import: dry run lists the changes, apply writes them; exports download", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Task3.2");
  ws.addRow([...TASK_COLUMNS]);
  ws.addRow(["Student", "01", demo.students[0].code, "Yes", "Grader Delta", "", "imported comment"]);
  ws.addRow(["Nobody", "Known", 123456, "Yes", "Grader Delta", "", ""]);
  const file = Buffer.from(await wb.xlsx.writeBuffer());

  await admin.goto("/admin/import-export");
  // the page also has the responses-sheet upload (S26): stay inside the workbook section
  const workbookImport = admin.getByRole("region", { name: /Import workbook/ });
  await workbookImport.locator('input[type="file"]').setInputFiles({ name: "Grading.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: file });
  await expect(workbookImport.getByRole("button", { name: "Apply" })).toBeDisabled();
  const dryRun = admin.waitForResponse((r) => r.url().endsWith("/admin/import-export/xlsx") && r.request().method() === "POST");
  await workbookImport.getByRole("button", { name: "Dry run" }).click();
  const { fingerprint } = (await (await dryRun).json()) as { fingerprint: string };
  const summary = admin.getByTestId("import-summary");
  await expect(summary).toContainText("Dry run — nothing was written.");
  await expect(summary).toContainText("1 unmatched");
  // the dry run's fingerprint does not vouch for another file: Apply of it is refused, nothing written
  ws.getRow(2).getCell(7).value = "a different comment";
  const other = await admin.request.post("/admin/import-export/xlsx", {
    headers: { origin: new URL(admin.url()).origin },
    multipart: {
      file: { name: "Grading.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(await wb.xlsx.writeBuffer()) },
      mode: "apply",
      courseId: String(demo.courseId),
      fingerprint,
    },
  });
  expect(other.status()).toBe(409);
  expect((await other.json()).error).toMatch(/run the dry run again/);
  await workbookImport.getByRole("button", { name: "Apply" }).click();
  await expect(summary).toContainText("Applied:");
  await expect(summary).toContainText("1 allocations");

  const download = admin.waitForEvent("download");
  await admin.getByRole("link", { name: /Grading workbook/ }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
  const csv = await admin.request.get("/admin/import-export/scores.csv");
  expect(csv.headers()["content-type"]).toContain("text/csv");
  expect(await csv.text()).toContain("Rubric score,Adjustments");
});

test("import and export routes refuse graders and cross-site posts", async ({ browser }) => {
  const grader = await signIn(browser, "grader.bravo@example.test");
  expect((await grader.request.get("/admin/import-export/scores.csv")).status()).toBe(403);
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const res = await admin.request.post("/admin/import-export/xlsx", { headers: { origin: "https://evil.example" }, multipart: { mode: "dry-run" } });
  expect(res.status()).toBe(403);
});
