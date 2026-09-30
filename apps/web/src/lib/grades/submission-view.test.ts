import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { cleanEntryPath, kindOf, listSubmission, readSubmissionEntry, sniffImage } from "./submission-view";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

async function zipOf(entries: Record<string, string | Uint8Array>): Promise<Buffer> {
  const z = new JSZip();
  for (const [name, data] of Object.entries(entries)) z.file(name, data);
  return Buffer.from(await z.generateAsync({ type: "uint8array" }));
}

describe("submission view", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function tmpFile(name: string, data: Buffer | Uint8Array | string) {
    const dir = mkdtempSync(path.join(tmpdir(), "rg-sv-"));
    dirs.push(dir);
    const p = path.join(dir, name);
    writeFileSync(p, data);
    return { name, path: p };
  }

  it("normalises entry paths and refuses traversal, absolute and junk paths", () => {
    expect(cleanEntryPath("./pkg/a.py")).toBe("pkg/a.py");
    expect(cleanEntryPath("pkg\\b.py")).toBe("pkg/b.py");
    expect(cleanEntryPath("../etc/passwd")).toBeNull();
    expect(cleanEntryPath("/etc/passwd")).toBeNull();
    expect(cleanEntryPath("C:/x")).toBeNull();
    expect(cleanEntryPath("a//b")).toBeNull();
    expect(cleanEntryPath("__MACOSX/pkg/._a.py")).toBeNull();
    expect(cleanEntryPath("pkg/build/x.o")).toBeNull();
    expect(kindOf("pkg/setup.cfg")).toBe("text");
    expect(kindOf("data/shot.png")).toBe("image");
    expect(kindOf("a.bin")).toBe("binary");
  });

  it("lists and reads entries of a zip, opening one nested archive level", async () => {
    const inner = await zipOf({ "ias0220_900001/package.xml": "<package/>", "ias0220_900001/data/s.png": PNG, "__MACOSX/x": "junk" });
    const outer = tmpFile("sub.zip", await zipOf({ "nested.zip": inner }));
    const tree = await listSubmission({ files: [outer] });
    expect(tree.map((t) => [t.path, t.kind])).toEqual([
      ["ias0220_900001/data/s.png", "image"],
      ["ias0220_900001/package.xml", "text"],
    ]);
    const xml = await readSubmissionEntry({ files: [outer] }, "ias0220_900001/package.xml");
    expect(Buffer.from(xml.bytes).toString()).toBe("<package/>");
    expect(xml.mime).toContain("text/plain");
    const img = await readSubmissionEntry({ files: [outer] }, "ias0220_900001/data/s.png");
    expect(img.mime).toBe("image/png");
    await expect(readSubmissionEntry({ files: [outer] }, "../../etc/passwd")).rejects.toThrow(/not found/);
    await expect(readSubmissionEntry({ files: [outer] }, "ias0220_900001/package.xml", 3)).rejects.toThrow(/too large/);
  });

  it("an image whose bytes are not an image is served as a download, not inline", async () => {
    const z = tmpFile("s.zip", await zipOf({ "evil.png": "<svg onload=alert(1)>" }));
    const r = await readSubmissionEntry({ files: [z] }, "evil.png");
    expect(r).toMatchObject({ kind: "binary", mime: "application/octet-stream" });
    expect(sniffImage(PNG)).toBe("image/png");
  });

  it("several files: each archive is a folder, loose files stay files; corrupt zips are reported", async () => {
    const a = tmpFile("code.zip", await zipOf({ "a.py": "print(1)" }));
    const b = tmpFile("shot.png", PNG);
    expect((await listSubmission({ files: [a, b] })).map((t) => t.path)).toEqual(["code.zip/a.py", "shot.png"]);
    expect((await readSubmissionEntry({ files: [a, b] }, "code.zip/a.py")).kind).toBe("text");
    expect((await readSubmissionEntry({ files: [a, b] }, "shot.png")).mime).toBe("image/png");
    const bad = tmpFile("bad.zip", "not a zip");
    await expect(listSubmission({ files: [bad] })).rejects.toThrow(/could not be read/);
  });
});
