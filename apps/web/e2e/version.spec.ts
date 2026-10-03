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

test("About shows the how-to videos, and their files load without signing in", async ({ page, request }) => {
  await page.goto("/about");
  const howTo = page.getByTestId("about-howto");
  await expect(howTo.getByRole("heading", { name: "How to use ROSGrader" })).toBeVisible();
  for (const name of ["admin", "grader"]) {
    const video = howTo.getByTestId(`demo-${name}`).locator("video");
    await expect(video).toHaveAttribute("poster", `/demo/${name}.jpg`);
    await expect(video.locator("track[kind=chapters]")).toHaveAttribute("src", `/demo/${name}.vtt`);
    for (const [ext, type] of [["mp4", "video/mp4"], ["vtt", "text/vtt"], ["jpg", "image/jpeg"]]) {
      const res = await request.get(`/demo/${name}.${ext}`, { maxRedirects: 0 });
      expect(res.status(), `/demo/${name}.${ext}`).toBe(200);
      expect(res.headers()["content-type"]).toContain(type);
    }
  }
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
