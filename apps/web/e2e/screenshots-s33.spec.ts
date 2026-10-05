import path from "node:path";
import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@/lib/auth/cookie";
import { createInvite } from "@/lib/auth/invites";
import { createSession } from "@/lib/auth/session";
import { acceptInvite } from "@/lib/auth/invites-accept";
import { users } from "@/lib/db/schema";
import { E2E_PASSWORD, passwordSignIn, totpFromKey } from "./support/accounts";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb } from "./support/seed";
import { BASE_URL } from "./support/servers";

/**
 * Opt-in captures for the S33 pull request: SCREENSHOTS=1 npx playwright test e2e/screenshots-s33.spec.ts
 * → docs/screens/s33-{login,login-code,invite-accept,welcome-qr,profile-security}-{1440,390}-{light,dark}.png.
 * Synthetic accounts only. SCREENSHOTS_DIR=<dir> saves elsewhere.
 */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);
test.afterEach(closeContexts);
const OUT = process.env.SCREENSHOTS_DIR ?? path.resolve(__dirname, "../../../docs/screens");
const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;

const PLAIN = "screen.person@example.test";
const TWO_STEP = "screen.twostep@example.test";
let inviteLink = "";
let key = "";

function adminId(): number {
  return e2eDb().select().from(users).where(eq(users.email, "admin.bootstrap@example.test")).get()!.id;
}

/** An account with a password, made the way the accept form makes it. */
async function account(email: string, fullName: string): Promise<void> {
  const db = e2eDb();
  if (db.select().from(users).where(eq(users.email, email)).get()) return;
  const { link } = createInvite(db, { id: adminId(), role: "admin" }, { role: "grader", boundEmail: email });
  const result = await acceptInvite(db, link.split("/invite/")[1], { fullName, password: E2E_PASSWORD });
  expect(result.ok).toBe(true);
}

test.beforeAll(async ({ browser }) => {
  // authenticator secrets and invites are sealed with the server's key
  process.env.ROSGRADER_SECRET_KEY = process.env.E2E_SECRET_KEY;
  // the bootstrap admin is created by their first sign-in (a fresh database when this spec runs alone)
  const admin = await (await newContext(browser)).newPage();
  await admin.goto("/login");
  await admin.getByRole("button", { name: /Admin Bootstrap/ }).click();
  await expect(admin).toHaveURL(/\/admin\/overview$/);
  await admin.context().close();
  await account(PLAIN, "Screen Person");
  await account(TWO_STEP, "Screen Twostep");
  const db = e2eDb();
  const { link } = createInvite(db, { id: adminId(), role: "admin" }, { role: "grader", boundEmail: "invited.screen@gmail.example.test" });
  inviteLink = `/invite/${link.split("/invite/")[1]}`;
});

/** `reach` opens the screen; when it returns a locator, only that element is captured (else the full page). */
/**
 * Signed in as `email` without the sign-in form: the per-client sign-in limit (20 per 15 min, all of this run comes from
 * one address) would refuse a capture loop that signs in each time.
 */
async function signedIn(page: Page, email: string): Promise<void> {
  const db = e2eDb();
  const user = db.select().from(users).where(eq(users.email, email)).get()!;
  const { token } = createSession(db, user.id, { authMethod: "password" });
  await page.context().addCookies([{ name: SESSION_COOKIE, value: token, url: BASE_URL }]);
}

async function capture(browser: Browser, name: string, reach: (page: Page) => Promise<Locator | void>): Promise<void> {
  for (const colorScheme of SCHEMES)
    for (const width of WIDTHS) {
      const page = await (await newContext(browser, { viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme })).newPage();
      const element = await reach(page);
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      const file = path.join(OUT, `s33-${name}-${width}-${colorScheme}.png`);
      if (element) await element.screenshot({ path: file, animations: "disabled" });
      else await page.screenshot({ path: file, animations: "disabled", fullPage: true });
      await page.context().close();
    }
}

test("two-step on for the code-step account", async ({ browser }) => {
  const page = await (await newContext(browser)).newPage();
  await passwordSignIn(page, TWO_STEP);
  await page.goto("/profile#security");
  const setup = page.getByRole("form", { name: "Set up two-step" });
  await setup.getByLabel("Current password").fill(E2E_PASSWORD);
  await setup.getByRole("button", { name: "Set up" }).click();
  key = (await page.getByTestId("twostep-secret").textContent())!.trim();
  await page.getByLabel("6-digit code from your authenticator app").fill(await totpFromKey(key));
  await page.getByRole("button", { name: "Turn on two-step" }).click();
  await expect(page.getByTestId("twostep-done")).toBeVisible();
});

test("login, both steps", async ({ browser }) => {
  await capture(browser, "login", async (page) => {
    await page.goto("/login");
    await expect(page.getByRole("form", { name: "Sign in" }).getByRole("button", { name: "Sign in" })).toBeEnabled();
  });
  await capture(browser, "login-code", async (page) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(TWO_STEP);
    await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
    await page.getByRole("form", { name: "Sign in" }).getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByLabel("6-digit code from your authenticator app")).toBeFocused();
  });
});

test("invite accept", async ({ browser }) => {
  await capture(browser, "invite-accept", async (page) => {
    await page.goto(inviteLink);
    await expect(page.getByRole("button", { name: "Create account and sign in" })).toBeEnabled();
  });
});

test("welcome with the QR, and Profile security", async ({ browser }) => {
  await capture(browser, "welcome-qr", async (page) => {
    await signedIn(page, PLAIN);
    await page.goto("/welcome");
    // the offer skips the password only right after it was created: ask for it if the window has passed
    const form = page.getByRole("form", { name: "Set up two-step" });
    await form.getByRole("button", { name: "Set up" }).click();
    const qr = page.getByRole("img", { name: /QR code/ });
    const again = page.getByRole("form", { name: "Set up two-step" }).getByLabel("Current password");
    await expect(qr.or(again)).toBeVisible();
    if (await again.isVisible()) {
      await again.fill(E2E_PASSWORD);
      await page.getByRole("form", { name: "Set up two-step" }).getByRole("button", { name: "Set up" }).click();
    }
    await expect(qr).toBeVisible();
  });
  await capture(browser, "profile-security", async (page) => {
    await signedIn(page, PLAIN);
    // the section alone: a full-page capture draws the sticky shell header across the middle
    await page.goto("/profile");
    const section = page.getByRole("region", { name: "Sign-in & security" });
    await expect(section).toBeVisible();
    return section;
  });
});
