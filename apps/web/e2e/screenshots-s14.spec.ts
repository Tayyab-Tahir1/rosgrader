import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { moodleConnections } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { moodleTokenLink } from "./support/moodle-link";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * Opt-in captures for the S14 pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s14.spec.ts
 * → docs/screens/s14-{login,signin-settings,users-upn,moodle-connection,grader-waiting}-{1440,390}-{light,dark}.png (synthetic data only).
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);
const OUT = path.resolve(__dirname, "../../../docs/screens");
const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;
type Scheme = (typeof SCHEMES)[number];

async function open(browser: Browser, width: number, scheme: Scheme, email?: string): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme })).newPage();
  if (email) {
    await page.goto("/login");
    await page.getByLabel("Or type any email").fill(email);
    await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
  }
  return page;
}

async function shot(page: Page, name: string, width: number, scheme: Scheme) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `s14-${name}-${width}-${scheme}.png`), animations: "disabled", fullPage: true });
}

test("login page: Uni-ID password first, Sign in with Microsoft below", async ({ browser }) => {
  for (const scheme of SCHEMES)
    for (const width of WIDTHS) {
      const page = await open(browser, width, scheme);
      await page.goto("/login");
      await expect(page.getByRole("button", { name: /Sign in with Microsoft instead/ })).toBeVisible();
      await expect(page.getByRole("form", { name: "Sign in with your TalTech account" }).getByRole("button", { name: "Sign in" })).toBeVisible();
      await shot(page, "login", width, scheme);
    }
});

test("Admin → Settings → Sign-in options, with the manual switch's state", async ({ browser }) => {
  for (const scheme of SCHEMES)
    for (const width of WIDTHS) {
      const page = await open(browser, width, scheme, "admin.bootstrap@example.test");
      await page.goto("/admin/settings");
      const section = page.getByTestId("signin-options");
      await expect(section.getByTestId("signin-manual-status")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await section.screenshot({ path: path.join(OUT, `s14-signin-settings-${width}-${scheme}.png`), animations: "disabled" });
    }
});

test("Admin → Users: TalTech username (UPN) for users not yet linked to Microsoft", async ({ browser }) => {
  for (const scheme of SCHEMES)
    for (const width of WIDTHS) {
      const page = await open(browser, width, scheme, "admin.bootstrap@example.test");
      await page.goto("/admin/users");
      const table = page.getByRole("table", { name: "Users" });
      const form = table.getByTestId("upn-form").first();
      await expect(form).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const file = path.join(OUT, `s14-users-upn-${width}-${scheme}.png`);
      if (width === 390) {
        // The table scrolls sideways on a phone: bring the control into view and capture what the screen shows.
        await form.scrollIntoViewIfNeeded();
        await page.screenshot({ path: file, animations: "disabled" });
      } else {
        await table.screenshot({ path: file, animations: "disabled" });
      }
    }
});

test("grader waiting state: no admin has connected Moodle", async ({ browser }) => {
  const demo = seedCourse();
  for (const scheme of SCHEMES)
    for (const width of WIDTHS) {
      const page = await open(browser, width, scheme, "grader.alpha@example.test");
      await page.goto(`/queue/${demo.tasks.t1.id}`);
      await expect(page.getByTestId("moodle-waiting")).toBeVisible();
      await shot(page, "grader-waiting", width, scheme);
    }
});

test("Admin → Moodle connection, connected", async ({ browser }) => {
  const admin = await open(browser, 1440, "light", "admin.bootstrap@example.test");
  await admin.goto("/admin/moodle");
  const launch = await admin.getByTestId("moodle-launch-link").getAttribute("href");
  await admin.getByLabel("Moodle token link").fill(await moodleTokenLink(launch!, "admin.bootstrap@example.test"));
  await admin.getByRole("button", { name: "Connect Moodle" }).click();
  await expect(admin.getByTestId("moodle-status")).toHaveText(/Connected/);
  try {
    for (const scheme of SCHEMES)
      for (const width of WIDTHS) {
        const page = await open(browser, width, scheme, "admin.bootstrap@example.test");
        await page.goto("/admin/moodle");
        await expect(page.getByTestId("moodle-status")).toHaveText(/Connected/);
        await shot(page, "moodle-connection", width, scheme);
      }
  } finally {
    e2eDb().delete(moodleConnections).where(eq(moodleConnections.moodleUserId, 900001)).run();
  }
});
