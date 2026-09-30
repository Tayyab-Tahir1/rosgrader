import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("production loader", () => {
  it("a full number-match login works when the relay runs under tsx (npm start)", async () => {
    const { stdout } = await promisify(execFile)(path.join(root, "node_modules", ".bin", "tsx"), ["test/support/tsx-smoke.ts"], {
      cwd: root,
      timeout: 60_000,
    });
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({ state: "done", known: true });
  }, 70_000);
});
