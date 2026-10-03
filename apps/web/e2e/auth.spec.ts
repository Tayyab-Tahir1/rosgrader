import { type Browser, expect, type Page, test } from "@playwright/test";

test.describe.configure({ mode: "serial" });

async function devSignIn(page: Page, email: string) {
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
}

async function signInAsAdmin(page: Page) {
  await page.goto("/login");
  await page.getByRole("button", { name: /Admin Bootstrap/ }).click();
  await expect(page).toHaveURL(/\/admin\/overview$/);
}

async function createGraderInvite(page: Page): Promise<string> {
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "Invite" }).click();
  await expect(page.getByRole("radio", { name: /Grader/ })).toBeChecked();
  await page.getByRole("radio", { name: /send the link myself/ }).check();
  await page.getByRole("button", { name: "Create grader invite link" }).click();
  const link = await page.getByTestId("invite-link").inputValue();
  expect(link).toMatch(/\/invite\/[\w-]{43}$/);
  await page.keyboard.press("Escape");
  return link;
}

async function redeemInFreshContext(browser: Browser, link: string, email: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Grader" })).toBeVisible();
  await page.getByRole("link", { name: /Continue to sign in/ }).click();
  await expect(page).toHaveURL(/\/login\?invite=/);
  await expect(page.getByText(/joining as/)).toBeVisible();
  await devSignIn(page, email);
  return { context, page };
}

test("bootstrap admin invites a grader who joins with the grader nav", async ({ page, browser }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await signInAsAdmin(page);
  const adminNav = page.getByRole("navigation", { name: "Admin navigation" });
  await expect(adminNav.getByRole("link", { name: "Users & invites" })).toBeVisible();
  await expect(adminNav.getByRole("link", { name: "Audit log" })).toBeVisible();

  const link = await createGraderInvite(page);
  const { context, page: grader } = await redeemInFreshContext(browser, link, "new.grader@example.test");
  await expect(grader).toHaveURL(/\/queue$/);
  const graderNav = grader.getByRole("navigation", { name: "Grader navigation" });
  await expect(graderNav.getByRole("link", { name: "My queue" })).toBeVisible();
  await expect(graderNav.getByRole("link", { name: "Profile" })).toBeVisible();
  await expect(grader.getByRole("link", { name: "Users & invites" })).toHaveCount(0);

  await grader.goto("/admin/users");
  await expect(grader).toHaveURL(/\/queue$/);
  await context.close();

  await page.reload();
  await expect(page.getByTestId("user-row-new.grader@example.test")).toContainText("Grader");
  await expect(page.getByTestId("invite-row").first()).toContainText("Used");
  expect(errors).toEqual([]);
});

test("an invite link works only once", async ({ page, browser }) => {
  await signInAsAdmin(page);
  const link = await createGraderInvite(page);
  const first = await redeemInFreshContext(browser, link, "grader.once@example.test");
  await expect(first.page).toHaveURL(/\/queue$/);
  await first.context.close();

  const context = await browser.newContext();
  const second = await context.newPage();
  await second.goto(link);
  await expect(second.getByRole("heading", { name: "This link can't be used" })).toBeVisible();
  await context.close();
});

test("an uninvited identity is refused and lands on /not-invited", async ({ page }) => {
  await page.goto("/login");
  await devSignIn(page, "stranger@example.test");
  await expect(page).toHaveURL(/\/not-invited\?reason=not_invited$/);
  await expect(page.getByRole("heading", { name: /not invited/ })).toBeVisible();
  await page.goto("/admin/overview");
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Foverview$/);
});

test("signing out from the user menu leaves the app with a full page load, and the session stays ended", async ({ page }) => {
  await signInAsAdmin(page);
  // a client-side navigation would keep this; a full page load drops it
  await page.evaluate(() => Object.assign(window, { __beforeSignOut: true }));
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login\?signedout=1$/, { timeout: 5_000 });
  await expect(page.getByRole("button", { name: /Account menu/ })).toHaveCount(0);
  expect(await page.evaluate(() => "__beforeSignOut" in window)).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("button", { name: /Account menu/ })).toHaveCount(0);
  await page.goto("/queue");
  await expect(page).toHaveURL(/\/login\?next=%2Fqueue$/);
  await page.goto("/admin/users");
  await expect(page).toHaveURL(/\/login/);
});

test("a slow sign-out keeps the app covered, even after Escape closes the menu", async ({ page }) => {
  await signInAsAdmin(page);
  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) await new Promise((r) => setTimeout(r, 1_500));
    await route.continue();
  });
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByTestId("signing-out")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("signing-out")).toBeVisible();
  await expect(page).toHaveURL(/\/login\?signedout=1$/, { timeout: 5_000 });
});

test("a sign-out request that fails still leaves the app: the sign-out page says so", async ({ page }) => {
  await signInAsAdmin(page);
  // the run's first visit to /logout: under next dev the route compiles now, not inside the 5 s below
  expect((await page.request.get("/logout")).ok()).toBe(true);
  // Server actions POST to the current page with a Next-Action header: drop those as a dead network would. Intercept
  // only that URL, so the navigation to /logout?error=1 never waits in Playwright's request interception (CI once saw
  // that navigation start and not finish within 5 s while every request was routed).
  const actionUrl = (url: URL) => url.pathname === "/admin/overview";
  await page.route(actionUrl, (route) => (route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort("failed") : route.continue()));
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/logout\?error=1$/, { timeout: 5_000 });
  await expect(page.getByRole("button", { name: /Account menu/ })).toHaveCount(0);
  // by its text: Next's route announcer is a second (empty) role="alert" element once it has announced a navigation
  await expect(page.getByRole("alert").filter({ hasText: /could not sign you out/i })).toBeVisible();
  await page.unroute(actionUrl);
  await page.getByRole("button", { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/login\?signedout=1$/, { timeout: 5_000 });
  await page.goto("/admin/users");
  await expect(page).toHaveURL(/\/login/);
});
