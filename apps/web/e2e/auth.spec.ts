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

test("signing out ends the session", async ({ page }) => {
  await signInAsAdmin(page);
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login\?signedout=1$/);
  await page.goto("/admin/users");
  await expect(page).toHaveURL(/\/login/);
});
