import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb, testEnv } from "@/test/helpers";
import { diskInfo, formatBytes, storageUsage } from "./usage";

let base: string;
let dataDir: string;
beforeEach(() => {
  testEnv();
  base = mkdtempSync(path.join(tmpdir(), "rg-usage-"));
  dataDir = path.join(base, "shared", "data");
  const put = (rel: string, n: number) => {
    mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    writeFileSync(path.join(base, rel), Buffer.alloc(n));
  };
  put("shared/data/submissions/1/1001/v1/a.zip", 1000);
  put("shared/data/peers/1/student-1.v1.zip", 1000);
  put("shared/data/media/abc.png", 300);
  put("shared/data/tmp/checker-x/f", 50);
  put("shared/data/rosgrader.sqlite", 4096);
  put("shared/backups/daily-1.sqlite", 4096);
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
  delete process.env.E2E_FAKE_DISK;
  vi.unstubAllEnvs();
});

describe("storage usage", () => {
  it("adds up each category under DATA_DIR and the backups beside it", async () => {
    const u = await storageUsage(memoryDb(), dataDir);
    const by = Object.fromEntries(u.categories.map((c) => [c.key, c.bytes]));
    expect(by).toEqual({ submissions: 2000, media: 300, reports: 0, database: 4096, backups: 4096, temp: 50 });
    expect(u.disk?.totalBytes).toBeGreaterThan(0);
    expect(u.disk!.usedPercent).toBeGreaterThanOrEqual(0);
    expect(u.disk!.usedPercent).toBeLessThanOrEqual(100);
  });

  it("uses the e2e disk stand-in only when asked to", async () => {
    writeFileSync(path.join(dataDir, "e2e-disk.json"), JSON.stringify({ usedPercent: 85 }));
    expect((await diskInfo(dataDir))?.usedPercent).not.toBe(85);
    process.env.E2E_FAKE_DISK = "1";
    vi.stubEnv("ROSGRADER_E2E", "1");
    expect((await diskInfo(dataDir))?.usedPercent).toBe(85);
  });

  it("never uses the e2e disk stand-in without ROSGRADER_E2E=1, nor with NODE_ENV=production", async () => {
    writeFileSync(path.join(dataDir, "e2e-disk.json"), JSON.stringify({ usedPercent: 85 }));
    process.env.E2E_FAKE_DISK = "1";
    vi.stubEnv("ROSGRADER_E2E", "");
    expect((await diskInfo(dataDir))?.usedPercent).not.toBe(85);
    vi.stubEnv("ROSGRADER_E2E", "1");
    vi.stubEnv("NODE_ENV", "production");
    expect((await diskInfo(dataDir))?.usedPercent).not.toBe(85);
  });

  it("formats bytes for people", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(25 * 1024 ** 3)).toBe("25 GB");
  });
});
