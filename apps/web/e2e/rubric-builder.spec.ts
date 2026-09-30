import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";

test.describe.configure({ mode: "serial" });

const MEDIA = path.resolve(__dirname, "../../../fixtures/media");
const PNG = path.join(MEDIA, "wheel-rig-reference.png");
const WEBM = path.join(MEDIA, "wheel-rig-motion.webm");

async function signInAsAdmin(page: Page) {
  await page.goto("/login");
  await page.getByRole("button", { name: /Admin Bootstrap/ }).click();
  await expect(page).toHaveURL(/\/admin\/overview$/);
}

async function addItem(page: Page, type: string): Promise<Locator> {
  const section = page.getByTestId("section-editor").first();
  const before = await section.getByTestId("item-editor").count();
  await section.getByRole("button", { name: "Add item" }).click();
  await page.getByRole("menuitem", { name: type }).click();
  await expect(section.getByTestId("item-editor")).toHaveCount(before + 1);
  return section.getByTestId("item-editor").last();
}

async function expectSaved(page: Page) {
  await expect(page.getByTestId("save-state")).toContainText(/Saved|All changes saved/, { timeout: 15_000 });
}

let editUrl = "";

test("admin builds a sheet with an image and a video, publishes it, and a grader preview gates Submit", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await signInAsAdmin(page);
  await page.getByRole("navigation", { name: "Admin navigation" }).getByRole("link", { name: "Grading sheets" }).click();
  await expect(page.getByRole("heading", { name: "Grading sheets", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "New sheet" }).click();
  await page.getByLabel("Title", { exact: true }).fill("E2E wheel rig sheet");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page).toHaveURL(/\/admin\/rubrics\/\d+\/edit$/);
  editUrl = page.url();
  // An empty sheet cannot be published.
  await expect(page.getByTestId("publish")).toBeDisabled();

  const grid = await addItem(page, "Grid (rows × options)");
  await grid.getByLabel("Criterion title").fill("Criterion 1. Dimensions");
  await grid.getByLabel("Row 1 text").fill("Wheel spacing is 0.35 m");
  await grid.getByLabel("Row 1 points for Yes").fill("3");

  const media = await addItem(page, "Image or video");
  await media.getByLabel("Title", { exact: true }).fill("Reference");
  await media.getByTestId("media-upload-input").setInputFiles(PNG);
  await expect(media.getByTestId("media-editor-row")).toHaveCount(1, { timeout: 15_000 });
  await media.getByLabel("Alt text (image)").fill("Top view: wheel spacing 0.35 m, diameter 0.10 m");
  await media.getByTestId("media-upload-input").setInputFiles(WEBM);
  await expect(media.getByTestId("media-editor-row")).toHaveCount(2, { timeout: 15_000 });
  await media.getByLabel("Alt text (video)").fill("The robot drives forward, then turns in place");

  const choice = await addItem(page, "Single choice");
  await choice.getByLabel("Question", { exact: true }).fill("Joints are continuous");
  await choice.getByLabel("Option 1 label").fill("All correct");
  await choice.getByLabel("Option 2 label").fill("Mistakes");
  await choice.getByLabel("Option 2 points").fill("-2");
  await expectSaved(page);

  // Live preview renders the uploaded media from /api/media.
  const preview = page.getByRole("complementary", { name: "Preview as grader" });
  const img = preview.getByTestId("sheet-image");
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(480);
  const video = preview.getByTestId("sheet-video");
  await expect(video).toHaveAttribute("preload", "metadata");
  await expect.poll(() => video.evaluate((el) => Math.round((el as HTMLVideoElement).duration)), { timeout: 15_000 }).toBe(2);

  const src = await img.getAttribute("src");
  const res = await page.request.get(src!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/png");
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");
  const ranged = await page.request.get((await video.getAttribute("src"))!, { headers: { range: "bytes=0-15" } });
  expect(ranged.status()).toBe(206);
  expect(ranged.headers()["content-type"]).toBe("video/webm");

  await page.getByTestId("publish").click();
  await expect(page.getByTestId("version-status")).toContainText("Published", { timeout: 15_000 });
  await expect(page.getByLabel("Criterion title")).toBeDisabled();

  await page.getByRole("link", { name: "Preview" }).click();
  await expect(page.getByRole("heading", { name: /Preview as grader · v1/ })).toBeVisible();
  const sheet = page.getByTestId("grading-sheet");
  const submit = sheet.getByTestId("sheet-submit");
  await expect(sheet.getByTestId("sheet-image")).toBeVisible();
  await expect(sheet.getByTestId("sheet-video")).toBeVisible();
  await expect(submit).toBeDisabled();
  await sheet.getByRole("button", { name: /2 required items left/ }).click();
  await expect(sheet.getByTestId("missing-list")).toContainText("Joints are continuous");

  await sheet.getByRole("radiogroup", { name: "Wheel spacing is 0.35 m" }).getByText("Yes").click();
  await expect(submit).toBeDisabled();
  await sheet.getByRole("radiogroup", { name: /Joints are continuous/ }).getByText("Mistakes").click();
  await expect(submit).toBeEnabled();
  await expect(sheet.getByTestId("sheet-points")).toContainText("1 pts");
  await submit.click();
  await expect(page.getByTestId("preview-notice")).toContainText("Nothing was saved");
  expect(errors).toEqual([]);
});

test("editing a published sheet starts version 2 and leaves v1 untouched", async ({ page }) => {
  await signInAsAdmin(page);
  await page.goto(editUrl);
  await page.getByTestId("new-version").click();
  await expect(page.getByTestId("version-status")).toContainText("v2");
  await expect(page.getByTestId("version-status")).toContainText("Draft");
  await page.getByLabel("Criterion title").fill("Criterion 1. Dimensions (v2)");
  await expectSaved(page);
  await page.getByLabel("Version").selectOption({ label: "v1 · published" });
  await expect(page.getByLabel("Criterion title")).toHaveValue("Criterion 1. Dimensions");
  await page.goto("/admin/rubrics");
  await expect(page.getByTestId(/^rubric-row-/).first()).toContainText("v2");
});

test("media needs a session and ids cannot traverse", async ({ page, browser }) => {
  await signInAsAdmin(page);
  await page.goto(editUrl);
  const src = await page.getByRole("complementary", { name: "Preview as grader" }).getByTestId("sheet-image").getAttribute("src");
  const context = await browser.newContext();
  const anon = await context.request.get(`http://localhost:${process.env.E2E_PORT ?? 3200}${src}`, { maxRedirects: 0 });
  expect([307, 401]).toContain(anon.status());
  await context.close();
  const traversal = await page.request.get("/api/media/..%2F..%2Frosgrader.sqlite");
  expect(traversal.status()).toBe(404);
});
