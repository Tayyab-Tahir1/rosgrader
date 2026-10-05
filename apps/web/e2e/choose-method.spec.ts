import path from "node:path";
import { type APIRequestContext, type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import { RELAY_STACK } from "../playwright.config";
import { closeContexts, newContext } from "./support/contexts";
import { BASE_URL } from "./support/servers";

/**
 * S16: Microsoft offers a passkey first; the relay takes "Other ways to sign in" and the user picks a method the relay
 * can pass on. Runs with Sign in with Microsoft not configured (as in production). Synthetic accounts only
 * (services/relay/scripts/e2e-stack.ts). With SCREENSHOTS=1 the chooser, SMS code and call views are also captured
 * → docs/screens/s16-{chooser,sms-code,call-wait}-{1440,390}-{light,dark}.png.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);
// Sign-in starts are limited per client (10 per 15 min): this spec signs in from its own synthetic addresses
// (TEST-NET-2), so it doesn't use up the budget of the specs that run after it.
const client = (n: number) => ({ "x-forwarded-for": `198.51.100.${n}` });
test.use({ extraHTTPHeaders: client(16) });

const PASSWORD = "Synthetic-E2E-pass!";
const EMAIL = "relay.choose@example.test";
const IDP = `http://127.0.0.1:${RELAY_STACK.idp}`;
const METHOD_COOKIE = "rg_method";

async function approve(request: APIRequestContext, email: string) {
  const response = await request.post(`${IDP}/_control/settle?status=approved&email=${encodeURIComponent(email)}`);
  expect(response.ok()).toBe(true);
}

async function uniIdSignIn(page: Page, email: string) {
  await page.getByLabel("Uni-ID email").fill(email);
  const form = page.getByRole("form", { name: "Sign in with your TalTech account" });
  await form.getByLabel("Password").fill(PASSWORD);
  await form.getByRole("button", { name: "Sign in" }).click();
}

/** S33: every invite is for an email — here the synthetic Uni-ID account that redeems it. */
async function graderInvite(browser: Browser, email: string): Promise<string> {
  const admin = await (await newContext(browser)).newPage();
  await admin.goto("/login");
  await admin.getByRole("button", { name: /Admin Bootstrap/ }).click();
  await expect(admin).toHaveURL(/\/admin\/overview$/);
  await admin.goto("/admin/users");
  await admin.getByRole("button", { name: "Invite" }).click();
  await admin.getByRole("radio", { name: /send the link myself/ }).check();
  await admin.getByLabel(/Their email/).fill(email);
  await admin.getByRole("button", { name: "Create grader invite link" }).click();
  return admin.getByTestId("invite-link").inputValue();
}

/** Signed out again, but still the same browser (its remembered method stays). */
async function signOutKeepingBrowser(context: BrowserContext) {
  const kept = (await context.cookies()).filter((c) => c.name === METHOD_COOKIE);
  await context.clearCookies();
  await context.addCookies(kept);
}

const chooser = (page: Page) => page.getByRole("list", { name: "Verification methods" });
const methodCookie = async (context: BrowserContext) => (await context.cookies()).find((c) => c.name === METHOD_COOKIE);

test("password → passkey → other ways → chooser → Authenticator → number → approve → signed in; the type is remembered", async ({ page, browser, request }) => {
  const link = await graderInvite(browser, EMAIL);
  await page.goto(link);
  await page.getByRole("link", { name: /Continue to sign in/ }).click();
  await uniIdSignIn(page, EMAIL);
  await expect(page.getByRole("heading", { name: "Choose how to verify" })).toBeVisible({ timeout: 30_000 });
  // Relayable methods only, with Microsoft's own (masked) labels: no passkey, no phone number.
  await expect(chooser(page).getByRole("button")).toHaveText(["Approve a request on my Microsoft Authenticator app", "Use a verification code", "Text •••", "Call •••"]);
  expect(await page.content()).not.toMatch(/5555|passkey/i);
  await chooser(page).getByRole("button", { name: "Approve a request on my Microsoft Authenticator app" }).click();
  await expect(page.getByTestId("mfa-number")).toHaveText("62", { timeout: 30_000 });
  await approve(request, EMAIL);
  await expect(page).toHaveURL(/\/queue$/, { timeout: 30_000 });

  const cookie = await methodCookie(page.context());
  expect(cookie).toMatchObject({ value: "push", httpOnly: true, sameSite: "Lax", path: "/" });
  expect(cookie!.expires - Date.now() / 1000).toBeGreaterThan(179 * 24 * 3600);
});

test("the remembered choice skips the chooser; 'Use a different method next time' forgets it", async ({ page, request }) => {
  // A new browser context per test: give it the cookie the first test's browser ended with.
  await page.context().addCookies([{ name: METHOD_COOKIE, value: "push", url: BASE_URL, httpOnly: true, sameSite: "Lax" }]);
  await page.goto("/login");
  await uniIdSignIn(page, EMAIL);
  await expect(page.getByTestId("mfa-number")).toHaveText("62", { timeout: 30_000 });
  await expect(chooser(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Use a different method next time" }).click();
  await expect(page.getByRole("button", { name: "Use a different method next time" })).toHaveCount(0);
  expect(await methodCookie(page.context())).toBeUndefined();
  await approve(request, EMAIL);
  await expect(page).toHaveURL(/\/queue$/, { timeout: 30_000 });

  await signOutKeepingBrowser(page.context());
  await page.goto("/login");
  await uniIdSignIn(page, EMAIL);
  await expect(page.getByRole("heading", { name: "Choose how to verify" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Cancel sign-in" }).click();
});

test("SMS: the code we texted signs in, and SMS is remembered", async ({ page }) => {
  await page.goto("/login");
  await uniIdSignIn(page, EMAIL);
  await chooser(page).getByRole("button", { name: "Text •••" }).click({ timeout: 30_000 });
  await expect(page.getByText("Enter the code we texted to you.")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Verification code", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page).toHaveURL(/\/queue$/, { timeout: 30_000 });
  expect((await methodCookie(page.context()))?.value).toBe("sms");
});

test("a passkey with no other way, Microsoft not configured: the self-help message, never the manual sign-in", async ({ page, browser }) => {
  const link = await graderInvite(browser, "relay.passkey@example.test");
  await page.goto(link);
  await page.getByRole("link", { name: /Continue to sign in/ }).click();
  await uniIdSignIn(page, "relay.passkey@example.test");
  const alert = page.getByRole("main").getByRole("alert");
  await expect(alert).toContainText("Your account only offers a passkey here, which can't be used through ROSGrader.", { timeout: 30_000 });
  await expect(alert).not.toContainText(/manual/i);
  const help = alert.getByRole("link", { name: /mysignins\.microsoft\.com\/security-info/ });
  await expect(help).toHaveAttribute("href", "https://mysignins.microsoft.com/security-info");
  await expect(help).toHaveAttribute("rel", "noreferrer noopener");
  await expect(page.getByTestId("handoff")).toHaveCount(0);
});

test.describe("screens", () => {
  test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
  const OUT = path.resolve(__dirname, "../../../docs/screens");
  let captures = 16;

  async function capture(browser: Browser, width: number, scheme: "light" | "dark", reach: (page: Page) => Promise<void>, name: string) {
    const page = await (
      await newContext(browser, { viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, extraHTTPHeaders: client(++captures) })
    ).newPage();
    await page.goto("/login");
    await uniIdSignIn(page, EMAIL);
    await reach(page);
    // The pointer is left where "Sign in" was, which is now over an option: move it off so nothing shows as hovered.
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(OUT, `s16-${name}-${width}-${scheme}.png`), animations: "disabled", fullPage: true });
    await page.getByRole("button", { name: "Cancel sign-in" }).click();
    await expect(page.getByRole("form", { name: "Sign in with your TalTech account" }).getByLabel("Password")).toBeVisible();
  }

  test("chooser, SMS code view and call wait at 1440 and 390, light and dark", async ({ browser }) => {
    test.setTimeout(240_000);
    for (const scheme of ["light", "dark"] as const)
      for (const width of [1440, 390]) {
        await capture(browser, width, scheme, (page) => expect(chooser(page)).toBeVisible({ timeout: 30_000 }), "chooser");
        await capture(
          browser,
          width,
          scheme,
          async (page) => {
            await chooser(page).getByRole("button", { name: "Text •••" }).click({ timeout: 30_000 });
            await expect(page.getByText("Enter the code we texted to you.")).toBeVisible({ timeout: 30_000 });
          },
          "sms-code",
        );
        await capture(
          browser,
          width,
          scheme,
          async (page) => {
            await chooser(page).getByRole("button", { name: "Call •••" }).click({ timeout: 30_000 });
            await expect(page.getByRole("heading", { name: "Answer the call" })).toBeVisible({ timeout: 30_000 });
          },
          "call-wait",
        );
      }
  });
});
