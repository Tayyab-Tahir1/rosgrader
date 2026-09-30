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

async function uniIdSignIn(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel("Uni-ID email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in with Uni-ID" }).click();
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
  await admin.page.goto("/admin/users");
  await admin.page.getByRole("button", { name: "Invite" }).click();
  await admin.page.getByRole("button", { name: "Create grader invite link" }).click();
  const link = await admin.page.getByTestId("invite-link").inputValue();

  await page.goto(link);
  await page.getByRole("link", { name: /Continue to sign in/ }).click();
  await expect(page.getByText(/joining as/)).toBeVisible();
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

test("a wrong password shows clear copy and the password is never echoed", async ({ page }) => {
  await page.goto("/login");
  await uniIdSignIn(page, "relay.push@example.test", "Wrong-Synthetic-pass!");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("wasn't accepted", { timeout: 30_000 });
  await expect(page.getByLabel("Uni-ID email")).toHaveValue("relay.push@example.test");
  await expect(page.getByLabel("Password")).toHaveValue("");
  expect(await page.content()).not.toContain("Wrong-Synthetic-pass!");
});

test("TOTP: a wrong code is re-asked; an uninvited account is refused after the right code", async ({ page }) => {
  await page.goto("/login");
  await uniIdSignIn(page, "relay.totp@example.test");
  const code = page.getByLabel("Verification code", { exact: true });
  await expect(code).toBeVisible({ timeout: 30_000 });
  await code.fill("000000");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByText("That code didn't work")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Verification code", { exact: true }).fill("246810");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page).toHaveURL(/\/not-invited\?reason=not_invited$/, { timeout: 30_000 });
});

test("push approval can be cancelled, returning to the sign-in form", async ({ page }) => {
  await page.goto("/login");
  await uniIdSignIn(page, "relay.push@example.test");
  await expect(page.getByText("Check your phone")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Cancel sign-in" }).click();
  await expect(page.getByRole("button", { name: "Sign in with Uni-ID" })).toBeVisible();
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
