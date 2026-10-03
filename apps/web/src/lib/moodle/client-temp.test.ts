import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** downloadFile's temp name made predictable, to plant a file under it (the real one is 64 random bits). */
vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomBytes: (n: number) => Buffer.alloc(n, 0xab),
}));

const { createFakeMoodle, FAKE_BASE_URL, GOOD_TOKEN, loadCourseFixture } = await import("./testing/fake-moodle");

const fileurl = `${FAKE_BASE_URL}/webservice/pluginfile.php/12/assignsubmission_file/submission_files/1/screenshot.png`;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "moodle-temp-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("downloadFile's temp file", () => {
  it("is opened exclusively (wx): a file already there is neither written through nor removed", async () => {
    const planted = path.join(dir, `.${"ab".repeat(8)}.part`);
    writeFileSync(planted, "not the app's");
    const f = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
    await expect(f.client.downloadFile(fileurl, GOOD_TOKEN, path.join(dir, "x.png"))).rejects.toMatchObject({ code: "EEXIST" });
    expect(readFileSync(planted, "utf8")).toBe("not the app's");
    expect(readdirSync(dir)).toEqual([path.basename(planted)]);
  });
});
