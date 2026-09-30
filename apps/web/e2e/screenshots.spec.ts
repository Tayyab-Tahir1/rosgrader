import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

/** Mockup captures for PR review. Opt-in: SCREENSHOTS=1 npm run test:e2e -- screenshots */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/mockups/*.png");

const OUT = path.resolve(__dirname, "../../../docs/mockups");

const SCREENS: { name: string; url: string; prepare?: (page: Page) => Promise<void> }[] = [
  { name: "login", url: "/mockup/login" },
  { name: "login-mfa", url: "/mockup/login?state=mfa-number" },
  { name: "queue", url: "/mockup/queue?as=grader" },
  { name: "review", url: "/mockup/review?as=grader" },
  {
    name: "review-rubric",
    url: "/mockup/review?as=grader",
    prepare: async (page) => {
      await page.getByRole("complementary", { name: "Report and rubric" }).evaluate((el) => {
        const rubric = el.querySelector("#rubric-title");
        el.scrollTop = rubric instanceof HTMLElement ? rubric.offsetTop - 8 : 0;
      });
    },
  },
  { name: "review-rotation", url: "/mockup/review?as=grader&confirm=1" },
  { name: "overview", url: "/mockup/overview?as=admin" },
  { name: "users", url: "/mockup/users?as=admin" },
  { name: "users-invite-role", url: "/mockup/users?as=admin&invite=open" },
  { name: "users-invite-link", url: "/mockup/users?as=admin&invite=link" },
];

for (const width of [1440, 1024]) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`${width} ${scheme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: scheme });
      for (const screen of SCREENS) {
        test(screen.name, async ({ page }) => {
          await page.goto(screen.url);
          await page.waitForLoadState("networkidle");
          await expect(page.locator("h1, h2").first()).toBeVisible();
          await screen.prepare?.(page);
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path: path.join(OUT, `${screen.name}-${width}-${scheme}.png`), animations: "disabled" });
        });
      }
    });
  }
}
