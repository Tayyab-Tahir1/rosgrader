import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { RELAY_STACK } from "../playwright.config";

/**
 * Real sign-in flow against the synthetic Uni-ID stack (services/relay/scripts/e2e-stack.ts): the web app talks to
 * the relay, which drives Playwright's Chromium through fake Microsoft pages into a fake Moodle.
 */
test.describe.configure({ mode: "serial" });

const PASSWORD = "Synthetic-E2E-pass!";
const IDP = `http://127.0.0.1:${RELAY_STACK.idp}`;

async function approve(request: APIRequestContext, email: string) {
  const response = await request.post(`${IDP}/_control/settle?status=approved&email=${encodeURIComponent(email)}`);
  expect(response.ok()).toBe(true);
}

/** The TalTech sign-in under the password form (S33: only with the operator's emergency flag, as in this run). */
const taltechForm = (page: Page) => page.getByRole("form", { name: "Sign in with your TalTech account" });

async function uniIdSignIn(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel("Uni-ID email").fill(email);
  await taltechForm(page).getByLabel("Password").fill(password);
  await page.getByRole("form", { name: "Sign in with your TalTech account" }).getByRole("button", { name: "Sign in" }).click();
}

/** S33: every invite is for an email — here the synthetic Uni-ID account that redeems it. */
async function graderInvite(admin: Page, email: string): Promise<string> {
  await admin.goto("/admin/users");
  await admin.getByRole("button", { name: "Invite" }).click();
  await admin.getByRole("radio", { name: /send the link myself/ }).check();
  await admin.getByLabel(/Their email/).fill(email);
  await admin.getByRole("button", { name: "Create grader invite link" }).click();
  const link = await admin.getByTestId("invite-link").inputValue();
  await admin.keyboard.press("Escape");
  return link;
}

async function openInvite(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("link", { name: /Continue to sign in/ }).click();
  await expect(page).toHaveURL(/\/login\?invite=/);
}

async function devAdmin(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByRole("button", { name: /Admin Bootstrap/ }).click();
  await expect(page).toHaveURL(/\/admin\/overview$/);
  return { context, page };
}

test("an invited grader signs in with Uni-ID (number match) and the invite survives the flow", async ({ page, browser, request }) => {
  const admin = await devAdmin(browser);
  await openInvite(page, await graderInvite(admin.page, "relay.grader@example.test"));
  await uniIdSignIn(page, "relay.grader@example.test");
  await expect(page.getByTestId("mfa-number")).toHaveText("62", { timeout: 30_000 });
  await expect(page.getByText("Approve the sign-in")).toBeVisible();
  await expect(page.getByTestId("time-left")).toHaveText(/^\d:\d\d$/);
  expect(await page.content()).not.toContain(PASSWORD);
  await approve(request, "relay.grader@example.test");
  await expect(page).toHaveURL(/\/queue$/, { timeout: 30_000 });
  await expect(page.getByRole("navigation", { name: "Grader navigation" })).toBeVisible();

  await admin.page.goto("/admin/users");
  await expect(admin.page.getByTestId("user-row-relay.grader@example.test")).toContainText("Grader");
  // The synthetic Moodle does not offer mod_assign_save_grade: admins see it in the capability report.
  await expect(admin.page.getByTestId("capabilities-relay.grader@example.test")).toContainText("mod_assign_save_grade");
  await admin.context.close();
});

test("a wrong password shows clear copy and the password is never echoed", async ({ page, browser }) => {
  // relay.push joins first (invite redeemed with the dev stub), so the pre-check lets its attempts through.
  const admin = await devAdmin(browser);
  const joiner = await (await browser.newContext()).newPage();
  await openInvite(joiner, await graderInvite(admin.page, "relay.push@example.test"));
  await joiner.getByLabel("Or type any email").fill("relay.push@example.test");
  await joiner.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(joiner).toHaveURL(/\/queue$/);
  await joiner.context().close();
  await admin.context.close();

  await page.goto("/login");
  await uniIdSignIn(page, "relay.push@example.test", "Wrong-Synthetic-pass!");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("wasn't accepted", { timeout: 30_000 });
  await expect(page.getByLabel("Uni-ID email")).toHaveValue("relay.push@example.test");
  await expect(taltechForm(page).getByLabel("Password")).toHaveValue("");
  expect(await page.content()).not.toContain("Wrong-Synthetic-pass!");
});

test("TOTP through an invite: a wrong code is re-asked, the right one signs in", async ({ page, browser }) => {
  const admin = await devAdmin(browser);
  await openInvite(page, await graderInvite(admin.page, "relay.totp@example.test"));
  await admin.context.close();
  await uniIdSignIn(page, "relay.totp@example.test");
  const code = page.getByLabel("Verification code", { exact: true });
  await expect(code).toBeVisible({ timeout: 30_000 });
  await code.fill("000000");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByText("That code didn't work")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Verification code", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page).toHaveURL(/\/queue$/, { timeout: 30_000 });
});

// Microsoft is not configured in this suite (as in production): the guided step is always on (S16 split, option A′).
// The hand-off when it is off lives in microsoft.spec.ts.
test("a Microsoft page the relay does not know is shown to the user, who picks an option and gets signed in", async ({ page, browser }) => {
  const admin = await devAdmin(browser);
  await openInvite(page, await graderInvite(admin.page, "relay.guided@example.test"));
  await uniIdSignIn(page, "relay.guided@example.test");
  const shot = page.getByTestId("guided-screenshot");
  await expect(shot).toBeVisible({ timeout: 30_000 });
  await expect(shot).toHaveAttribute("src", /^data:image\/png;base64,/);
  await expect(page.getByRole("heading", { name: "Microsoft needs one more step" })).toBeVisible();
  // The synthetic page has a password box with a value: it is neither offered nor typed into.
  // (scoped to the TalTech sign-in: the ROSGrader password form above it is a different form, S33)
  await expect(page.getByRole("region", { name: "TalTech sign-in (emergency)" }).locator('input[type="password"]')).toHaveCount(0);
  expect(await page.content()).not.toContain("SECRET-PASSWORD-2");
  await page.getByRole("button", { name: "Use a different method" }).click();
  await expect(page).toHaveURL(/\/queue$/, { timeout: 30_000 });

  await admin.page.goto("/admin/audit");
  await expect(admin.page.getByText("login.guided_step").first()).toBeVisible();
  await admin.context.close();
});

test("push approval can be cancelled, returning to the sign-in form", async ({ page }) => {
  await page.goto("/login");
  await uniIdSignIn(page, "relay.push@example.test");
  await expect(page.getByText("Check your phone")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Cancel sign-in" }).click();
  await expect(page.getByRole("form", { name: "Sign in with your TalTech account" }).getByRole("button", { name: "Sign in" })).toBeVisible();
  // The relay attempt is gone: polling state is idle again.
  expect(await (await page.request.get("/login/relay")).json()).toEqual({ state: "idle" });
});

test("the manual token fallback is off by default and an admin can turn it on", async ({ page, browser }) => {
  await page.goto("/login/manual");
  await expect(page.getByRole("heading", { name: "Manual sign-in is turned off" })).toBeVisible();

  const admin = await devAdmin(browser);
  await admin.page.goto("/admin/users");
  await expect(admin.page.getByTestId("manual-login-status")).toContainText("off");
  await admin.page.getByRole("button", { name: "Turn on" }).click();
  await expect(admin.page.getByTestId("manual-login-status")).toContainText("on");

  await page.goto("/login");
  await page.getByRole("link", { name: /Moodle token link/ }).click();
  await expect(page.getByRole("heading", { name: "Sign in with a Moodle token link" })).toBeVisible();
  const launch = await page.getByRole("link", { name: /Open this Moodle link/ }).getAttribute("href");
  expect(launch).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${RELAY_STACK.moodle}/admin/tool/mobile/launch\\.php\\?service=moodle_mobile_app&passport=[a-f0-9]{32}&urlscheme=moodlemobile$`));
  await page.getByLabel("Moodle token link", { exact: true }).fill("not a token");
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("moodlemobile://token=");

  await admin.page.getByRole("button", { name: "Turn off" }).click();
  await expect(admin.page.getByTestId("manual-login-status")).toContainText("off");
  await admin.context.close();
});

test("without JavaScript the password never reaches the URL (native submit is a POST to /login/nojs)", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/login");
  const form = page.getByRole("form", { name: "Sign in with your TalTech account" });
  await expect(form).toHaveAttribute("method", "post");
  await expect(page.getByRole("form", { name: "Sign in with your TalTech account" }).getByRole("button", { name: "Sign in" })).toBeDisabled();
  await page.getByLabel("Uni-ID email").fill("relay.grader@example.test");
  await taltechForm(page).getByLabel("Password").fill(PASSWORD);
  // Implicit submission (Enter) is blocked by the disabled default button; force a native submit anyway.
  await taltechForm(page).getByLabel("Password").press("Enter");
  expect(page.url()).not.toContain("password");
  const response = await page.request.post("/login/nojs", { form: { email: "relay.grader@example.test", password: PASSWORD }, maxRedirects: 0 });
  expect(response.status()).toBe(303);
  expect(response.headers()["location"]).toBe("/login?nojs=1");
  await page.goto("/login?nojs=1");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("needs JavaScript");
  expect(page.url()).not.toContain(PASSWORD);
  await context.close();
});

test("an email that could not be admitted never reaches the relay (generic 'not invited' copy)", async ({ page }) => {
  await page.goto("/login");
  await uniIdSignIn(page, "stranger@example.test");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("isn't set up for ROSGrader");
  await expect(taltechForm(page).getByLabel("Password")).toHaveValue("");
});

test("the Moodle profile email must be the typed email (no claiming an invited address)", async ({ page, browser }) => {
  const admin = await devAdmin(browser);
  await openInvite(page, await graderInvite(admin.page, "relay.alias@example.test"));
  await admin.context.close();
  await uniIdSignIn(page, "relay.alias@example.test");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Moodle profile email is not the email you typed", { timeout: 30_000 });
  await expect(page).toHaveURL(/\/login\?invite=/);
});
