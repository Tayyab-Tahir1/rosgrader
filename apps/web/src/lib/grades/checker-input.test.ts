import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** checkerInput's copy path: `link` fails on demand; `copyFile` is the real one, recorded. */
const fsCalls = vi.hoisted(() => ({
  linkError: null as string | null,
  copies: [] as { src: string; dest: string; mode: number | undefined }[],
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    link: async (src: string, dest: string) => {
      if (fsCalls.linkError) throw Object.assign(new Error(`${fsCalls.linkError}: synthetic`), { code: fsCalls.linkError });
      return real.link(src, dest);
    },
    copyFile: async (src: string, dest: string, mode?: number) => {
      fsCalls.copies.push({ src, dest, mode });
      return real.copyFile(src, dest, mode);
    },
  };
});

const { checkerInput } = await import("./analysis");
const { constants } = await import("node:fs");

let dataDir: string;
let files: { name: string; path: string }[];
beforeEach(() => {
  fsCalls.linkError = null;
  fsCalls.copies = [];
  dataDir = mkdtempSync(path.join(tmpdir(), "rg-input-"));
  files = ["main.py", "notes.txt"].map((name) => {
    const p = path.join(dataDir, `src-${name}`);
    writeFileSync(p, `synthetic ${name}\n`);
    return { name, path: p };
  });
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const tmpEntries = () => readdirSync(path.join(dataDir, "tmp"));

describe("checkerInput: link, else copy", () => {
  it("hard-links when it can (no copy)", async () => {
    const dir = await checkerInput(dataDir, files);
    expect(fsCalls.copies).toEqual([]);
    expect(statSync(path.join(dir, "main.py")).ino).toBe(statSync(files[0].path).ino);
  });

  it.each(["EXDEV", "EPERM"])("on %s (another device, links not allowed) it copies, never over an existing file", async (code) => {
    fsCalls.linkError = code;
    const dir = await checkerInput(dataDir, files);
    expect(readdirSync(dir).sort()).toEqual(["main.py", "notes.txt"]);
    expect(readFileSync(path.join(dir, "main.py"), "utf8")).toBe("synthetic main.py\n");
    expect(statSync(path.join(dir, "main.py")).ino).not.toBe(statSync(files[0].path).ino);
    expect(fsCalls.copies.map((c) => [path.basename(c.dest), c.mode])).toEqual([
      ["main.py", constants.COPYFILE_EXCL],
      ["notes.txt", constants.COPYFILE_EXCL],
    ]);
  });

  it("EEXIST is never copied over: it fails, and the half-built dir is removed", async () => {
    fsCalls.linkError = "EEXIST";
    await expect(checkerInput(dataDir, files)).rejects.toMatchObject({ code: "EEXIST" });
    expect(fsCalls.copies).toEqual([]);
    expect(tmpEntries()).toEqual([]);
    expect(files.every((f) => existsSync(f.path))).toBe(true);
  });

  it("any other link error is not turned into a copy either", async () => {
    fsCalls.linkError = "EACCES";
    await expect(checkerInput(dataDir, files)).rejects.toMatchObject({ code: "EACCES" });
    expect(fsCalls.copies).toEqual([]);
    expect(tmpEntries()).toEqual([]);
  });
});
