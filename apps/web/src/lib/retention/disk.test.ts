import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeUnder, treeBytes } from "./disk";

let base: string;
let root: string;
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), "rg-disk-"));
  root = path.join(base, "data");
  mkdirSync(path.join(root, "submissions/1/1001/v1/.rosgrader"), { recursive: true });
  writeFileSync(path.join(root, "submissions/1/1001/v1/a.zip"), Buffer.alloc(1000));
  writeFileSync(path.join(root, "submissions/1/1001/v1/.rosgrader/a.view.zip"), Buffer.alloc(500));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("treeBytes", () => {
  it("sums regular files recursively; a missing path is 0", async () => {
    expect(await treeBytes(path.join(root, "submissions/1/1001"))).toBe(1500);
    expect(await treeBytes(path.join(root, "nope"))).toBe(0);
  });

  it("never follows a symlink (counts nothing behind it)", async () => {
    mkdirSync(path.join(base, "outside"));
    writeFileSync(path.join(base, "outside/big"), Buffer.alloc(9000));
    symlinkSync(path.join(base, "outside"), path.join(root, "submissions/1/1001/v1/link"));
    expect(await treeBytes(path.join(root, "submissions/1/1001"))).toBe(1500);
  });
});

describe("removeUnder", () => {
  it("removes a dir strictly inside the root and reports the bytes freed", async () => {
    const freed = await removeUnder(root, path.join(root, "submissions/1/1001"));
    expect(freed).toBe(1500);
    expect(existsSync(path.join(root, "submissions/1/1001"))).toBe(false);
    expect(existsSync(path.join(root, "submissions/1"))).toBe(true);
  });

  it("is a no-op (0) when the target does not exist", async () => {
    expect(await removeUnder(root, path.join(root, "submissions/9/9"))).toBe(0);
  });

  it("refuses the root itself and anything outside it", async () => {
    await expect(removeUnder(root, root)).rejects.toThrow(/outside/);
    await expect(removeUnder(root, path.join(root, "../outside"))).rejects.toThrow(/outside/);
  });

  it("refuses a target that is a symlink, and one whose parent resolves outside the root", async () => {
    mkdirSync(path.join(base, "victim/x"), { recursive: true });
    writeFileSync(path.join(base, "victim/x/keep"), "keep");
    symlinkSync(path.join(base, "victim/x"), path.join(root, "submissions/1/1002"));
    await expect(removeUnder(root, path.join(root, "submissions/1/1002"))).rejects.toThrow(/symlink/);
    symlinkSync(path.join(base, "victim"), path.join(root, "submissions/2"));
    await expect(removeUnder(root, path.join(root, "submissions/2/x"))).rejects.toThrow(/outside/);
    expect(existsSync(path.join(base, "victim/x/keep"))).toBe(true);
  });

  it("removes a symlink found inside the tree without touching its target", async () => {
    mkdirSync(path.join(base, "victim"));
    writeFileSync(path.join(base, "victim/keep"), "keep");
    symlinkSync(path.join(base, "victim"), path.join(root, "submissions/1/1001/v1/link"));
    await removeUnder(root, path.join(root, "submissions/1/1001"));
    expect(existsSync(path.join(base, "victim/keep"))).toBe(true);
  });
});
