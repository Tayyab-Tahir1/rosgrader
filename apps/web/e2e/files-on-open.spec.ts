import { copyFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { confirmRotation } from "@/lib/allocation/drops";
import { makeAllocation } from "@/lib/allocation/testing/synthetic";
import { submissions } from "@/lib/db/schema";
import { submissionDir } from "@/lib/files/paths";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * S18 "files on open" on a task WITHOUT a check spec (the demo's Task 3.2): the tree shows as soon as the student is
 * opened, with the no-checks note; a .rar is opened through bsdtar; small screens get a Files button; an admin's
 * review link shows the files too. Synthetic files only. `S18_SHOTS=<dir>` also saves the PR screenshots there.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

const ROOT = path.resolve(__dirname, "../../..");
let demo: DemoCourse;
let t32: number;

/** Put a synthetic file into the student's download cache, as if Moodle had served it. */
function cacheFile(studentIndex: number, source: string, name: string) {
  const db = e2eDb();
  const student = demo.students[studentIndex];
  const sub = db.select().from(submissions).where(and(eq(submissions.taskId, t32), eq(submissions.studentId, student.id))).get()!;
  const target = path.join(submissionDir(process.env.E2E_DATA_DIR!, t32, student.moodleUserId!, sub.versionHash!), name);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
  db.update(submissions).set({ files: [{ name, size: statSync(target).size, mime: "application/octet-stream" }] }).where(eq(submissions.id, sub.id)).run();
}

test.beforeAll(() => {
  demo = seedCourse();
  t32 = demo.tasks.t32.id;
  makeAllocation(e2eDb(), t32, demo.students[0].id, demo.graders[0].id);
  // S46: Alpha also holds Student 01 on Task 2 (not graded yet): the rotation check is answered here
  confirmRotation(e2eDb(), { id: demo.graders[0].id, role: "grader" }, t32, demo.students[0].id);
  cacheFile(0, path.join(ROOT, "fixtures/submissions/task-2/good.zip"), `${demo.students[0].code}__good.zip`);
  cacheFile(1, path.join(ROOT, "apps/web/src/lib/files/fixtures/ok.rar"), "solution.rar");
  // student 2 stays uncached: there is no Moodle access in this suite
});

async function signIn(browser: Browser, email: string, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const page = await (await newContext(browser, { viewport })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function shot(page: Page, name: string) {
  if (!process.env.S18_SHOTS) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(process.env.S18_SHOTS, `s18-${name}.png`), animations: "disabled" });
}

const tree = (page: Page) => page.getByRole("complementary", { name: "Files" });

test("a task without a spec shows the file tree and the no-checks note — no analysis is started", async ({ browser }) => {
  const page = await signIn(browser, demo.graders[0].email);
  await page.goto(`/review/${t32}/${demo.students[0].id}`);
  await expect(page.getByTestId("no-spec-note")).toHaveText("No automatic checks for this task yet — review the files and fill the sheet manually.");
  await expect(tree(page).getByText("random_walker.py")).toBeVisible();
  await expect(page.getByTestId("analysis-progress")).toHaveCount(0);
  await shot(page, "no-spec-1440");
});

test("a .rar submission shows its files", async ({ browser }) => {
  const page = await signIn(browser, "admin.bootstrap@example.test");
  await page.goto(`/review/${t32}/${demo.students[1].id}?view=1`);
  await expect(tree(page).getByText("walker.py")).toBeVisible();
  await expect(tree(page).getByText("package.xml")).toBeVisible();
  await expect(page.getByTestId("files-notice")).toHaveCount(0);
  await tree(page).getByText("walker.py").click();
  await expect(page.getByText("print('synthetic walker')")).toBeVisible();
  await shot(page, "rar-view-1440");
});

test("at 390 px the Files button opens the tree", async ({ browser }) => {
  const page = await signIn(browser, demo.graders[0].email, { width: 390, height: 844 });
  await page.goto(`/review/${t32}/${demo.students[0].id}`);
  await expect(tree(page)).toBeHidden();
  await page.getByTestId("files-button").click();
  const dialog = page.getByTestId("files-dialog");
  await expect(dialog.getByText("random_walker.py")).toBeVisible();
  await shot(page, "no-spec-390-files");
  await dialog.getByText("random_walker.py").click();
  await expect(dialog).toBeHidden();
  await shot(page, "no-spec-390");
});

test("an admin's ?review=1 link shows the files; an uncached student without Moodle access says why", async ({ browser }) => {
  const page = await signIn(browser, "admin.bootstrap@example.test");
  await page.goto(`/review/${t32}/${demo.students[0].id}?review=1`);
  await expect(tree(page).getByText("random_walker.py")).toBeVisible();
  await page.goto(`/review/${t32}/${demo.students[2].id}?review=1`);
  await expect(page.getByTestId("files-error")).toContainText("Waiting for an admin to connect Moodle");
});
