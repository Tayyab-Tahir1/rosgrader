import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { closeContexts, newContext } from "./support/contexts";
import { seedCourse } from "./support/seed";

/**
 * S17 — a task's grading sheet from its Google Form link in one step. The e2e server reads SYNTHETIC forms from
 * fixtures/forms (E2E_FAKE_FORMS=1 with ROSGRADER_E2E=1); a changed form is an override file in E2E_DATA_DIR.
 * Set S17_SHOTS=<dir> to also save screenshots.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

const fixture = (name: string) => JSON.parse(readFileSync(path.resolve(process.cwd(), "../../fixtures/forms", `${name}.json`), "utf8"));
const linkOf = (name: string) => `https://docs.google.com/forms/d/e/${fixture(name).formId}/viewform`;

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.S17_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `s17-${name}.png`), animations: "disabled", fullPage: true });
}

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
});

test("admin pastes the link → Load sheet → a grader opens a student and sees the sheet", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const t2 = demo.tasks.t2;
  await admin.goto(`/admin/tasks/${t2.id}/settings`);
  await admin.getByLabel("Google Form link").fill(linkOf("task-2"));
  await admin.getByTestId("load-sheet").click();
  await expect(admin.getByTestId("sheet-ok")).toContainText("Loaded v1 — set the points.");
  await expect(admin.getByTestId("sheet-status")).toHaveText("Sheet v1 · points missing");
  await shot(admin, "settings-loaded");

  await admin.goto("/admin/tasks");
  await expect(admin.getByTestId("task-row").filter({ hasText: t2.title }).getByTestId("task-sheet-status")).toContainText("Sheet v1 · points missing");
  await shot(admin, "tasks-list");

  const grader = await signIn(browser, "grader.alpha@example.test");
  await grader.goto(`/review/${t2.id}/${demo.students[0].id}`); // Student 01 is Grader Alpha's in the demo course
  await expect(grader.getByTestId("grading-sheet")).toBeVisible({ timeout: 45_000 });
  await expect(grader.getByText("No grading sheet assigned")).toHaveCount(0);
  await expect(grader.getByText(linkOf("task-2"))).toHaveCount(0);
});

test("points quick fill in the editor updates the maximum", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto(`/admin/tasks/${demo.tasks.t2.id}/settings`);
  await admin.getByTestId("sheet-panel").getByRole("link", { name: "Set the points" }).click();
  await admin.getByTestId("new-version").click();
  await expect(admin.getByTestId("sheet-max")).toContainText("No points yet");
  const fill = admin.getByTestId("quick-fill").first();
  await fill.getByRole("spinbutton").fill("2");
  await fill.getByRole("button", { name: "Fill" }).click();
  await expect(admin.getByTestId("sheet-max")).toContainText(/Maximum \d+ points/);
  await shot(admin, "editor-quick-fill");
  await expect(admin.getByTestId("save-state")).toContainText(/Saved|All changes saved/, { timeout: 20_000 });
  await admin.getByTestId("publish").click();
  await expect(admin.getByTestId("published-dialog")).toBeVisible();
  await shot(admin, "published-use-now");
  await admin.getByTestId("use-now").click();
  await expect(admin.getByText(/Now grading .* with v2\./)).toBeVisible();
});

test("Update from link with a changed form → diff → “Use the new version”", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const t31 = demo.tasks.t31;
  await admin.goto(`/admin/tasks/${t31.id}/settings`);
  await admin.getByLabel("Google Form link").fill(linkOf("task-3.1"));
  await admin.getByTestId("load-sheet").click();
  await expect(admin.getByTestId("sheet-ok")).toContainText("Loaded v1");

  await admin.reload();
  await admin.getByTestId("update-from-link").click();
  await expect(admin.getByTestId("sheet-ok")).toHaveText("Nothing changed.");

  // the form changes: its title and the first question are renamed
  const form = fixture("task-3.1");
  const data = structuredClone(form.fbPublicLoadData);
  const firstQuestion = data[1][1].find((item: unknown[]) => item[3] === 7); // the first grid question
  firstQuestion[1] = "Renamed in the Google Form";
  const dir = path.join(process.env.E2E_DATA_DIR!, "fake-forms");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${form.formId}.json`), JSON.stringify({ fbPublicLoadData: data }));

  await admin.getByTestId("update-from-link").click();
  await expect(admin.getByTestId("sheet-new-version")).toContainText("version 2 is ready");
  await expect(admin.getByTestId("sheet-diff")).toContainText("“Renamed in the Google Form”");
  await shot(admin, "update-diff");
  await admin.getByTestId("use-new-version").click();
  await expect(admin.getByTestId("sheet-new-version").getByRole("status")).toContainText("In use");
  await expect(admin.getByTestId("sheet-status")).toContainText("Sheet v2");
});
