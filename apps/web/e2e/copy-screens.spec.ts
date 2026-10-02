import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { prepareReview, seedCourse } from "./support/seed";

/**
 * Screenshots of the copy-review screens on synthetic data (opt-in): SCREENS=1 npx playwright test e2e/copy-screens.spec.ts
 * → docs/screens/copy-<screen>-1440-<scheme>.png. Students 01, 09 and 17 hold the same archive (a group of three).
 */
test.skip(!process.env.SCREENS, "screenshots are opt-in (SCREENS=1)");
test.describe.configure({ mode: "serial" });

const OUT = path.resolve(__dirname, "../../../docs/screens");
let demo: DemoCourse;
test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
  demo = seedCourse({ base: 400, name: "IAS0220_EN_2026_sügis", term: "2026 Autumn" });
  prepareReview(demo, []);
});

const ADMIN = "admin.bootstrap@example.test";
const ALPHA = "grader.alpha@example.test";

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Alpha opens Student 01 and waits for the analysis; the pop-up is up. */
async function openStudent(page: Page) {
  await signIn(page, ALPHA);
  await page.goto(`/review/${demo.tasks.t2.id}/${demo.students[0].id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("copy-popup")).toBeVisible();
}

async function showFirstMatch(page: Page) {
  await page.getByTestId("copy-popup-first").click();
  await expect(page.getByTestId("copy-popup")).toBeHidden();
  await expect(page.getByTestId("copy-notice")).toBeVisible();
}

const SCREENS: { name: string; run: (page: Page) => Promise<void> }[] = [
  { name: "popup", run: openStudent },
  {
    name: "file-notice",
    run: async (page) => {
      await openStudent(page);
      await showFirstMatch(page);
    },
  },
  {
    name: "section-popover",
    run: async (page) => {
      await openStudent(page);
      await showFirstMatch(page);
      await page.locator('[data-line="24"]').hover();
      await expect(page.getByTestId("section-popover")).toBeVisible();
    },
  },
  {
    name: "compare",
    run: async (page) => {
      await openStudent(page);
      await page.getByTestId("copy-popup-compare").click();
      await expect(page.getByTestId("compare-column")).toHaveCount(3);
      await expect(page.getByTestId("compare-column").nth(2).locator('[data-line="20"][data-match]')).toHaveCount(1);
    },
  },
  {
    name: "admin-groups",
    run: async (page) => {
      await signIn(page, ADMIN);
      await page.goto(`/admin/similarity/${demo.tasks.t2.id}?view=groups`);
      await expect(page.getByTestId("copy-group").first()).toBeVisible();
    },
  },
];

for (const scheme of ["light", "dark"] as const) {
  test.describe(`1440 ${scheme}`, () => {
    test.use({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
    for (const screen of SCREENS) {
      test(screen.name, async ({ page }) => {
        await screen.run(page);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(OUT, `copy-${screen.name}-1440-${scheme}.png`), animations: "disabled" });
      });
    }
  });
}
