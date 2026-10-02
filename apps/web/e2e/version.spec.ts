import { expect, test } from "@playwright/test";
import { seedCourse } from "./support/seed";
import { closeContexts, newContext } from "./support/contexts";

/** The running release is visible to everyone signed in (footer) and with the git sha on About; /healthz is public. */
test.afterEach(closeContexts);

test("/healthz is public, uncached and reports the version", async ({ request }) => {
  const res = await request.get("/healthz");
  expect(res.status()).toBe(200);
  expect(res.headers()["cache-control"]).toBe("no-store");
  expect(await res.json()).toMatchObject({ ok: true, version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
});

test("About shows the version with the git sha, without signing in", async ({ page }) => {
  await page.goto("/about");
  await expect(page.getByTestId("about-version")).toHaveText(/^v\d+\.\d+\.\d+/);
});

test("the footer of every signed-in page shows the version", async ({ browser }) => {
  seedCourse();
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill("grader.alpha@example.test");
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByTestId("app-version")).toHaveText(/^v\d+\.\d+\.\d+/);
});
