import { copyFileSync, statSync } from "node:fs";
import path from "node:path";
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { allocations, students, submissions } from "@/lib/db/schema";
import { submissionDir } from "@/lib/files/paths";
import { findMediaTools } from "@/lib/files/video-convert";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, prepareReview, seedCourse } from "./support/seed";

/**
 * S47: the Media tab (was Screenshots) plays the videos a student submits. A WebM plays from the student's file, with
 * byte ranges for seeking; an AVI (no browser plays it) is converted to an MP4 copy when ffmpeg is installed, and says
 * it can't play here otherwise. Synthetic one-second clips from fixtures/media. Playwright's Chromium has no H.264
 * decoder (Chrome, Edge and Firefox do), so MP4s are checked by their bytes here, not by playing them.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

const MEDIA = path.resolve(process.cwd(), "../../fixtures/media");
const ffmpeg = findMediaTools({ production: false });
let demo: DemoCourse;
let studentId: number;

test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
  const db = e2eDb();
  const bravo = demo.graders.find((g) => g.email === "grader.bravo@example.test")!;
  studentId = db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, bravo.id))).get()!.studentId;
  const student = db.select().from(students).where(eq(students.id, studentId)).get()!;
  const sub = db.select().from(submissions).where(and(eq(submissions.taskId, demo.tasks.t2.id), eq(submissions.studentId, studentId))).get()!;
  const dir = submissionDir(process.env.E2E_DATA_DIR!, demo.tasks.t2.id, student.moodleUserId!, sub.versionHash!);
  const added = ["clip.webm", "clip.mp4", "clip.avi"].map((name) => {
    copyFileSync(path.join(MEDIA, name), path.join(dir, name));
    return { name, size: statSync(path.join(dir, name)).size, mime: "application/octet-stream" };
  });
  db.update(submissions).set({ files: [...(sub.files ?? []), ...added] }).where(eq(submissions.id, sub.id)).run();
});

async function openStudent(browser: Browser): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill("grader.bravo@example.test");
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(`/review/${demo.tasks.t2.id}/${studentId}`);
  await expect(page.getByRole("tree", { name: "Submission files" })).toBeVisible({ timeout: 45_000 });
  return page;
}

const loaded = (video: ReturnType<Page["getByTestId"]>) => video.evaluate((el) => (el as HTMLVideoElement).readyState);

test("the Media tab lists videos and screenshots; a WebM plays from the student's file, and videos seek with byte ranges", async ({ browser }) => {
  const page = await openStudent(browser);
  const tab = page.getByRole("tab", { name: /Media/ });
  await expect(tab).toContainText("5");
  await tab.click();
  await expect(page.getByTestId("screenshot-open")).toHaveCount(2);
  await expect(page.getByTestId("media-video")).toHaveCount(3);
  const webm = page.locator('[data-testid="media-video"][data-path="clip.webm"]');
  await expect(webm.getByTestId("video-player")).toHaveAttribute("src", /\/video\?path=clip\.webm&v=[^&]+$/);
  await expect.poll(() => loaded(webm.getByTestId("video-player")), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
  expect(await webm.getByTestId("video-player").evaluate((el) => Math.round((el as HTMLVideoElement).duration))).toBe(1);

  const mp4 = page.locator('[data-testid="media-video"][data-path="clip.mp4"]');
  const src = new URL((await mp4.getByRole("link", { name: "Download clip.mp4" }).getAttribute("href"))!, page.url()).toString();
  const part = await page.request.get(src, { headers: { range: "bytes=0-99" } });
  expect(part.status()).toBe(206);
  expect(part.headers()["content-range"]).toMatch(/^bytes 0-99\/\d+$/);
  expect(part.headers()["content-type"]).toBe("video/mp4");
  expect(part.headers()["accept-ranges"]).toBe("bytes");
  expect((await part.body()).byteLength).toBe(100);

  // a video picked in the file tree opens the Media tab on it
  await page.getByRole("tab", { name: /Code/ }).click();
  await page.getByRole("tree", { name: "Submission files" }).getByText("clip.webm").click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(webm).toHaveClass(/border-accent/);
});

test("an AVI is converted to a playable copy when ffmpeg is installed, or says it can't play here", async ({ browser }) => {
  const page = await openStudent(browser);
  await page.getByRole("tab", { name: /Media/ }).click();
  const avi = page.locator('[data-testid="media-video"][data-path="clip.avi"]');
  if (ffmpeg) {
    const download = new URL((await avi.getByRole("link", { name: "Download clip.avi" }).getAttribute("href"))!, page.url());
    const origin = { origin: new URL(page.url()).origin };
    await expect.poll(async () => ((await (await page.request.post(download.toString(), { headers: origin })).json()) as { state: string }).state, { timeout: 60_000 }).toBe("ready");
    // asking from another site is refused
    expect((await page.request.post(download.toString(), { headers: { origin: "https://elsewhere.example" } })).status()).toBe(403);
    download.searchParams.set("as", "play");
    const copy = await page.request.get(download.toString());
    expect(copy.status()).toBe(200);
    expect(copy.headers()["content-type"]).toBe("video/mp4");
    expect((await copy.body()).subarray(4, 8).toString("latin1")).toBe("ftyp");
    // the player switches to the copy; this Chromium can't decode its H.264, so it then says so (Chrome plays it)
    await expect(avi.locator('video[src*="as=play"], [data-testid="video-unplayable"]')).toBeVisible({ timeout: 20_000 });
  } else {
    await expect(avi.getByTestId("video-unplayable")).toContainText("install ffmpeg", { timeout: 30_000 });
  }
  await expect(avi.getByRole("link", { name: "Download clip.avi" })).toBeVisible();
});

/**
 * Opt-in, in the installed Google Chrome (it has the H.264 decoder Playwright's Chromium lacks): every video plays —
 * the WebM and MP4 from the student's files, the AVI from its converted copy — and the Media tab is captured:
 * SCREENSHOTS=1 npx playwright test e2e/media-videos.spec.ts → docs/screens/s47-media-{1440,390}-{light,dark}.png
 */
test("in Chrome every video plays; screenshots of the Media tab", async () => {
  test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1");
  const chrome = await chromium.launch({ channel: "chrome" });
  try {
    for (const scheme of ["light", "dark"] as const)
      for (const width of [1440, 390]) {
        const page = await (await newContext(chrome, { viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme })).newPage();
        await page.goto("/login");
        await page.getByLabel("Or type any email").fill("grader.bravo@example.test");
        await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
        await expect(page).not.toHaveURL(/\/login/);
        await page.goto(`/review/${demo.tasks.t2.id}/${studentId}`);
        await page.getByRole("tab", { name: /Media/ }).click();
        for (const name of ["clip.webm", "clip.mp4", "clip.avi"]) {
          await expect.poll(() => loaded(page.locator(`[data-path="${name}"] video`)), { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
        }
        await expect(page.locator('[data-path="clip.avi"] video')).toHaveAttribute("src", /as=play/);
        await page.waitForLoadState("networkidle");
        await page.screenshot({ path: path.resolve(__dirname, `../../../docs/screens/s47-media-${width}-${scheme}.png`), animations: "disabled" });
        await page.context().close();
      }
  } finally {
    await chrome.close();
  }
});
