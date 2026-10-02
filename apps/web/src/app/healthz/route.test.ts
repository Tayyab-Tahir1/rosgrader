import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "rg-healthz-"));
  vi.stubEnv("DATA_DIR", dir);
  vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "0.9.0");
  (globalThis as { rosgraderDb?: unknown }).rosgraderDb = undefined;
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  (globalThis as { rosgraderDb?: unknown }).rosgraderDb = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /healthz", () => {
  it("answers 200 with the version once the database opens and migrates", async () => {
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: "0.9.0" });
  });

  it("answers 503 without leaking the reason when the database cannot open", async () => {
    vi.stubEnv("DATA_DIR", path.join(dir, "rosgrader.sqlite", "not-a-dir")); // parent is created below as a file
    const fs = await import("node:fs");
    fs.writeFileSync(path.join(dir, "rosgrader.sqlite"), "x");
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ ok: false });
  });

  it("is never cached", async () => {
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
