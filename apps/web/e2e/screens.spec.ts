import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { gradeForScreens, prepareReview, seedCourse, seedScreensCourse } from "./support/seed";

/**
 * Screenshots of the real screens on synthetic data (opt-in): SCREENS=1 npx playwright test e2e/screens.spec.ts
 * → docs/screens/<screen>-<width>-<scheme>.png
 */
test.skip(!process.env.SCREENS, "screenshots are opt-in (SCREENS=1)");
test.describe.configure({ mode: "serial" });

const OUT = path.resolve(__dirname, "../../../docs/screens");
let demo: DemoCourse;
let review: DemoCourse;
test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
  // the review course first: the screens course (newest) stays the current one for overview & co.
  review = seedCourse({ base: 200, name: "IAS0220_EN_2026_sügis", term: "2026 Autumn" });
  prepareReview(review);
  gradeForScreens(review, 15); // Student 16 (Grader Alpha): submitted, for the view mode
  demo = seedScreensCourse();
});

/** Answer every row the "Needs you" tab still lists. */
async function answerNeedsYou(page: Page) {
  const sheet = page.getByTestId("grading-sheet");
  await sheet.getByRole("tab", { name: /Needs you/ }).click();
  for (let i = 0; i < 80; i++) {
    const unit = sheet.getByTestId("sheet-unit").first();
    if ((await unit.count()) === 0) break;
    const radio = unit.getByRole("radio").first();
    const text = unit.getByRole("textbox").first();
    if (await radio.count()) await radio.check();
    else if (await text.count()) await text.fill("Clean package. The publish rate is 1 Hz instead of 2 Hz (−1).");
    else break;
  }
}

interface Screen {
  name: string;
  as: string;
  /** Screens of the grading workspace use the review course. */
  course?: "review";
  url: (d: DemoCourse) => string;
  prepare?: (page: Page) => Promise<void>;
}

const ADMIN = "admin.bootstrap@example.test";
const ALPHA = "grader.alpha@example.test";

const SCREENS: Screen[] = [
  { name: "queue-landing", as: ALPHA, url: () => "/queue" },
  { name: "queue", as: ALPHA, url: (d) => `/queue/${d.tasks.t2.id}` },
  {
    name: "queue-rotation-card",
    as: ALPHA,
    url: (d) => `/queue/${d.tasks.t2.id}`,
    prepare: async (page) => {
      await page.getByTestId("rotation-chip").first().focus();
      await expect(page.getByTestId("rotation-card")).toBeVisible();
    },
  },
  {
    name: "queue-rotation-confirm",
    as: ALPHA,
    url: (d) => `/queue/${d.tasks.t2.id}`,
    prepare: async (page) => {
      const row = page.locator("[data-testid=queue-row][data-rotation=true]").filter({ hasText: "To do" }).first();
      await row.getByRole("link").first().click();
      await expect(page.getByTestId("rotation-confirm")).toBeVisible();
    },
  },
  {
    name: "queue-drop",
    as: ALPHA,
    url: (d) => `/queue/${d.tasks.t2.id}`,
    prepare: async (page) => {
      await page.getByRole("button", { name: /^Drop / }).first().click();
      await expect(page.getByTestId("drop-dialog")).toBeVisible();
    },
  },
  { name: "overview", as: ADMIN, url: () => "/admin/overview" },
  { name: "allocation", as: ADMIN, url: (d) => `/admin/tasks/${d.tasks.t2.id}/allocation` },
  {
    name: "allocation-distribute-preview",
    as: ADMIN,
    url: (d) => `/admin/tasks/${d.tasks.t31.id}/allocation`,
    prepare: async (page) => {
      await page.getByTestId("action-distribute").click();
      await expect(page.getByTestId("preview-summary")).toBeVisible();
    },
  },
  {
    name: "allocation-reassign",
    as: ADMIN,
    url: (d) => `/admin/tasks/${d.tasks.t2.id}/allocation`,
    prepare: async (page) => {
      await page.getByRole("button", { name: /^Reassign Student/ }).first().click();
      await expect(page.getByTestId("reassign-dialog")).toBeVisible();
    },
  },
  { name: "grades-points", as: ADMIN, url: (d) => `/admin/tasks/${d.tasks.t1.id}/grades` },
  { name: "task-settings", as: ADMIN, url: (d) => `/admin/tasks/${d.tasks.t2.id}/settings` },
  { name: "tasks", as: ADMIN, url: () => "/admin/tasks" },
  { name: "graders", as: ADMIN, url: () => "/admin/graders" },
  { name: "students", as: ADMIN, url: () => "/admin/students" },
  { name: "student-timeline", as: ADMIN, url: (d) => `/admin/students/${d.students[1].id}` },
  { name: "similarity", as: ADMIN, url: (d) => `/admin/similarity/${d.tasks.t2.id}` },
  { name: "import-export", as: ADMIN, url: () => "/admin/import-export" },
  { name: "audit", as: ADMIN, url: () => "/admin/audit" },
  { name: "profile", as: ALPHA, url: () => "/profile" },
  {
    name: "review-panel",
    as: ALPHA,
    course: "review",
    url: (d) => `/review/${d.tasks.t2.id}/${d.students[5].id}`,
    prepare: async (page) => {
      await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
      await page.getByTestId("grading-sheet").getByRole("tab", { name: /Auto — verify/ }).click();
    },
  },
  {
    name: "review-full-sheet",
    as: ALPHA,
    course: "review",
    url: (d) => `/review/${d.tasks.t2.id}/${d.students[5].id}`,
    prepare: async (page) => {
      await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
      await page.getByRole("group", { name: "Sheet layout" }).getByRole("button", { name: /Full sheet/ }).click();
      await expect(page.getByRole("group", { name: "Sheet layout" }).getByRole("button", { name: /Side panel/ })).toBeVisible();
    },
  },
  {
    name: "review-summary",
    as: ALPHA,
    course: "review",
    url: (d) => `/review/${d.tasks.t2.id}/${d.students[5].id}`,
    prepare: async (page) => {
      await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
      await answerNeedsYou(page);
      await page.getByTestId("sheet-submit").click();
      await expect(page.getByTestId("submit-summary")).toBeVisible();
    },
  },
  { name: "review-submitted", as: ALPHA, course: "review", url: (d) => `/review/${d.tasks.t2.id}/${d.students[15].id}` },
  {
    name: "review-similarity",
    as: ADMIN,
    course: "review",
    url: (d) => `/review/${d.tasks.t2.id}/${d.students[0].id}`,
    prepare: async (page) => {
      await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
      await page.getByRole("tab", { name: /Similarity/ }).click();
      const first = page.getByTestId("similar-student").first();
      if (await first.count()) {
        await first.getByRole("button").first().click();
        await expect(page.getByTestId("side-by-side")).toBeVisible();
      }
    },
  },
];

for (const width of [1440, 1024]) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`${width} ${scheme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: scheme });
      for (const screen of SCREENS) {
        test(screen.name, async ({ page }) => {
          await page.goto("/login");
          await page.getByLabel("Or type any email").fill(screen.as);
          await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
          await expect(page).not.toHaveURL(/\/login/);
          await page.goto(screen.url(screen.course === "review" ? review : demo));
          await page.waitForLoadState("networkidle");
          await expect(page.locator("h1").first()).toBeVisible();
          await screen.prepare?.(page);
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path: path.join(OUT, `${screen.name}-${width}-${scheme}.png`), animations: "disabled" });
        });
      }
    });
  }
}
