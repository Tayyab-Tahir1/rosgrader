import { writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { meetings, tasks } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { approveTaskGrades, connectMoodle, disconnectMoodle, e2eDb, seedCourse } from "./support/seed";

/**
 * Opt-in captures for the S46 pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s46.spec.ts
 * → docs/screens/s46-{publish,overview,history}-{1440,390}-{light,dark}.png. Synthetic course and meetings only.
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);
test.afterEach(closeContexts);
test.afterAll(() => disconnectMoodle([demo.admin.id]));
const OUT = path.resolve(__dirname, "../../../docs/screens");
const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;
type Scheme = (typeof SCHEMES)[number];

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  writeFileSync(path.join(process.env.E2E_DATA_DIR!, "e2e-disk.json"), JSON.stringify({ usedPercent: 42 }));
  const db = e2eDb();
  connectMoodle(demo.admin.id);
  db.update(tasks).set({ assignId: 7_300_000 + demo.tasks.t1.id }).where(eq(tasks.id, demo.tasks.t1.id)).run();
  approveTaskGrades(demo.tasks.t1.id, demo.admin.id);
  const at = new Date("2026-10-12T10:00:00Z");
  // most students met their TA for Task 1 with a spread of ratings; a few were absent, some have no meeting
  demo.students.slice(0, 18).forEach((s, i) => {
    const attended = i % 6 !== 4;
    const ta = demo.graders[i % demo.graders.length];
    db.insert(meetings).values({ courseId: demo.courseId, studentId: s.id, graderId: ta.id, taskId: demo.tasks.t1.id, meetingDate: `2026-10-${String(5 + (i % 7)).padStart(2, "0")}`, attended, score: attended ? 4 + ((i * 3) % 7) : null, createdAt: at, updatedAt: at, updatedBy: ta.id }).run();
  });
});

async function open(browser: Browser, email: string, width: number, scheme: Scheme): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function shot(page: Page, name: string, width: number, scheme: Scheme) {
  // hydrated first: the screenshot's caret hiding would otherwise land before React and read as a mismatch
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `s46-${name}-${width}-${scheme}.png`), animations: "disabled", fullPage: true });
}

test("Review → Publish with TA meetings, the overview markers, and a grader's history", async ({ browser }) => {
  for (const scheme of SCHEMES)
    for (const width of WIDTHS) {
      const admin = await open(browser, demo.admin.email, width, scheme);
      await admin.goto(`/admin/review?tab=publish&task=${demo.tasks.t1.id}`);
      await expect(admin.getByTestId("publish-row").first()).toBeVisible();
      await shot(admin, "publish", width, scheme);
      await admin.goto("/admin/overview");
      await expect(admin.getByTestId("meeting-chip").first()).toBeVisible();
      await shot(admin, "overview", width, scheme);
      const grader = await open(browser, demo.graders[0].email, width, scheme);
      await grader.goto("/queue/history");
      await expect(grader.getByTestId("history-table")).toBeVisible();
      await shot(grader, "history", width, scheme);
    }
});
