import path from "node:path";
import { expect, test } from "@playwright/test";

/** S8 captures for PR review (opt-in): SCREENSHOTS=1 npx playwright test e2e/rubric-screenshots.spec.ts */

const OUT = path.resolve(__dirname, "../../../docs/mockups");

const SCREENS = [
  { name: "grading-sheet-panel", url: "/mockup/grading-sheet?as=grader" },
  { name: "grading-sheet-full", url: "/mockup/grading-sheet?as=grader&layout=full" },
  { name: "grading-sheet-view", url: "/mockup/grading-sheet?as=grader&mode=view" },
  { name: "rubric-builder", url: "/mockup/rubric-builder?as=admin" },
];

test.skip(!process.env.SCREENSHOTS, "screenshots are opt-in");

for (const scheme of ["light", "dark"] as const) {
  test.describe(`1440 ${scheme}`, () => {
    test.use({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
    for (const screen of SCREENS) {
      test(screen.name, async ({ page }) => {
        await page.goto(screen.url);
        await page.waitForLoadState("networkidle");
        await expect(page.getByTestId(screen.name === "rubric-builder" ? "rubric-builder" : "grading-sheet")).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(OUT, `${screen.name}-1440-${scheme}.png`), animations: "disabled" });
      });
    }
    test("grading-sheet-zoom", async ({ page }) => {
      await page.goto("/mockup/grading-sheet?as=grader&mode=view");
      await page.waitForLoadState("networkidle");
      await page.getByRole("button", { name: /Zoom image/ }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(OUT, `grading-sheet-zoom-1440-${scheme}.png`), animations: "disabled" });
    });
  });
}
