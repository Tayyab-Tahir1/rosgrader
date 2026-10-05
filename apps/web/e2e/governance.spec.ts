import { type Browser, expect, type Page, test } from "@playwright/test";

/** Admin governance UI: with three admins, removal goes through a proposal, a banner and a vote. */
test.describe.configure({ mode: "serial" });

async function devSignIn(browser: Browser, email: string, invite?: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(invite ?? "/login");
  if (invite) await page.getByRole("link", { name: /Continue to sign in/ }).click();
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/overview$/);
  return page;
}

async function adminInvite(page: Page): Promise<string> {
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "Invite" }).click();
  await page.getByRole("radio", { name: /Admin/ }).check();
  await page.getByRole("radio", { name: /send the link myself/ }).check();
  await page.getByRole("button", { name: "Create admin invite link" }).click();
  const link = await page.getByTestId("invite-link").inputValue();
  await page.keyboard.press("Escape");
  return link;
}

test("removing an admin needs a proposal; the banner reaches every admin and a second yes passes it", async ({ browser }) => {
  const senior = await devSignIn(browser, "admin.bootstrap@example.test");
  const two = await devSignIn(browser, "gov.admin.two@example.test", await adminInvite(senior));
  await devSignIn(browser, "gov.admin.three@example.test", await adminInvite(senior));

  await senior.goto("/admin/users");
  // Adding admins is a single-admin action, but every admin sees it in the banner.
  await expect(senior.getByTestId("admin-additions")).toContainText("Gov Admin Three joined as admin through an invite");
  await expect(senior.getByTestId("admin-additions")).toContainText("Admin Bootstrap created an admin invite");
  // S32: each admin may dismiss what they have seen; it stays hidden after a reload.
  await senior.getByTestId("admin-additions-dismiss").click();
  await expect(senior.getByTestId("admin-additions")).toHaveCount(0);
  await senior.reload();
  await expect(senior.getByTestId("admin-additions")).toHaveCount(0);
  const target = senior.getByTestId("user-row-gov.admin.three@example.test");
  await expect(target.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
  await target.getByRole("combobox").selectOption("demote");
  await target.getByRole("button", { name: "Propose" }).click();
  await expect(senior.getByTestId("governance-banner")).toContainText("proposes to demote to grader Gov Admin Three");
  await expect(target).toContainText("Proposal open");

  await two.goto("/admin/overview");
  const banner = two.getByTestId("governance-banner");
  await expect(banner).toContainText("1 of 2 yes votes");
  await banner.getByRole("link", { name: "Review and vote" }).click();
  await two.getByRole("button", { name: "Vote yes" }).click();
  await expect(two.getByTestId("governance-banner")).toHaveCount(0);
  await expect(two.getByRole("list", { name: "Admin proposals" }).getByTestId("proposal-status").first()).toHaveText("Passed");
  await expect(two.getByTestId("user-row-gov.admin.three@example.test")).toContainText("Grader");
});
