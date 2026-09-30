import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { seedScreensCourse } from "./support/seed";

/**
 * Screenshots of the real screens on synthetic data (opt-in): SCREENS=1 npx playwright test e2e/screens.spec.ts
 * → docs/screens/<screen>-<width>-<scheme>.png
 */
test.skip(!process.env.SCREENS, "screenshots are opt-in (SCREENS=1)");
test.describe.configure({ mode: "serial" });

const OUT = path.resolve(__dirname, "../../../docs/screens");
let demo: DemoCourse;
test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
  demo = seedScreensCourse();
});

interface Screen {
  name: string;
  as: string;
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
];

for (const width of [1440, 1024]) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`${width} ${scheme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: scheme });
      for (const screen of SCREENS) {
        test(screen.name, async ({ page }) => {
          await page.goto("/login");
          await page.getByLabel("Or type any email").fill(screen.as);
          await page.getByRole("button", { name: "Sign in", exact: true }).click();
          await expect(page).not.toHaveURL(/\/login/);
          await page.goto(screen.url(demo));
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
