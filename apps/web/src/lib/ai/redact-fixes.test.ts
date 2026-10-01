import { describe, expect, it } from "vitest";
import { stripImageMetadata } from "./image";
import { buildPrompt } from "./prompt";
import { redactText } from "./redact";

/** The reviewer's inputs for fix round 1, item 3 — each one leaked before the fix. */
const juri = { fullName: "Jüri Õunapuu", firstName: "Jüri", lastName: "Õunapuu", email: "juri.ounapuu@students.example.test", code: "123456", moodleUserId: 987654 };
const wei = { fullName: "Wei Li", firstName: "Wei", lastName: "Li", email: "wei.li@students.example.test", code: "234567", moodleUserId: 555111 };
const mate = { fullName: "Kati Kask", firstName: "Kati", lastName: "Kask", email: "kati.kask@students.example.test", code: "222333" };
const gone = (out: string, ...bits: string[]) => bits.forEach((b) => expect(out.toLowerCase(), `still contains "${b}" in:\n${out}`).not.toContain(b.toLowerCase()));

describe("item 3a: names match across diacritics and short name parts count", () => {
  it("catches the ASCII spelling of a name written with diacritics, in any case", () => {
    const out = redactText("Author Juri Ounapuu; JURI OUNAPUU wrote this; jüri õunapuu again; Ounapuu, Juri", { student: juri });
    gone(out, "juri", "ounapuu", "jüri", "õunapuu");
  });

  it("catches the diacritic spelling when the stored name is ASCII", () => {
    expect(redactText("Jüri Õunapuu", { student: { fullName: "Juri Ounapuu" } })).not.toMatch(/Jüri|Õunapuu/);
  });

  it("keeps the rest of the text, diacritics included", () => {
    expect(redactText("# Kommentaar: töötab, aga õige sagedus on 2 Hz", { student: juri })).toBe("# Kommentaar: töötab, aga õige sagedus on 2 Hz");
  });

  it("does not drop two-letter name parts (Wei Li)", () => {
    const out = redactText("by Li Wei, Wei Li, li wei", { student: wei });
    gone(out, "li", "wei");
  });

  it("derives common handles: initial+surname, first.last, surname_first", () => {
    const out = redactText("jounapuu j.ounapuu juri_ounapuu ounapuu_juri juri.ounapuu", { student: juri });
    gone(out, "ounapuu", "juri");
  });
});

describe("item 3b: maintainer/author fields are redacted whatever the value", () => {
  it("package.xml", () => {
    const xml = `<package format="3">\n  <maintainer email="foo">Some Body</maintainer>\n  <maintainer email='a@b.c'>X</maintainer>\n  <author email="nobody">Plain Name</author>\n  <author>No Attr Name</author>\n  <license>Apache-2.0</license>\n</package>`;
    const out = redactText(xml, { student: juri });
    gone(out, "Some Body", "Plain Name", "No Attr Name", "foo", "nobody");
    expect(out).toContain("Apache-2.0");
    expect(out).toContain("<maintainer");
  });

  it("setup.py and setup.cfg", () => {
    const py = `setup(\n    maintainer='Zed Zed',\n    maintainer_email="zed",\n    author = "Ann Annson",\n    author_email='ann',\n    license='Apache-2.0',\n)`;
    const cfg = `[metadata]\nmaintainer = Zed Zed\nauthor_email = ann\nlicense = MIT\n`;
    const a = redactText(py, { student: juri });
    const b = redactText(cfg, { student: juri });
    gone(a, "Zed", "Ann", "'ann'");
    gone(b, "Zed", "ann");
    expect(a).toContain("Apache-2.0");
    expect(b).toContain("license = MIT");
  });
});

describe("item 3c: home folders, drives and shell prompts", () => {
  it("redacts the user segment of paths and prompts", () => {
    const out = redactText("[/home/jtamm/ros2_ws/src] (/Users/maria/dev/x) C:\\Users\\Mari Maasikas\\Desktop\\a.py C:/Users/bob/x\njtamm@ubuntu:~/ros2_ws$ colcon build\nroot@robot-01:/# ls", { student: juri });
    gone(out, "jtamm", "maria", "Maasikas", "bob", "ubuntu", "robot-01");
    expect(out).toContain("/home/<user>/ros2_ws/src");
    expect(out).toContain("colcon build");
  });
});

describe("item 3d: identities of everyone in the course", () => {
  it("redacts a copied teammate's code, name and email, and the student's own email local part", () => {
    const out = redactText("# copied from Kati Kask (kati.kask@students.example.test) 222333\nowner = juri.ounapuu", { student: juri, others: [mate, wei] });
    gone(out, "kati", "kask", "222333", "juri.ounapuu");
  });

  it("redacts ias0220_<6 digits> even when word characters follow or precede", () => {
    const out = redactText("ias0220_123456_final src/ias0220_654321v2 ias0220-777888.zip x_ias0220_111222", { student: juri });
    gone(out, "123456", "654321", "777888", "111222");
    expect(out).toContain("ias0220_<student>");
  });
});

describe("item 3e: screenshots lose their metadata", () => {
  const crc = (buf: Uint8Array) => {
    let c;
    const table: number[] = [];
    for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
    let crcv = 0xffffffff;
    for (const b of buf) crcv = table[(crcv ^ b) & 0xff] ^ (crcv >>> 8);
    return (crcv ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: number[]) => {
    const t = [...type].map((c) => c.charCodeAt(0));
    const body = new Uint8Array([...t, ...data]);
    const out = new Uint8Array(12 + data.length);
    new DataView(out.buffer).setUint32(0, data.length);
    out.set(body, 4);
    new DataView(out.buffer).setUint32(8 + data.length, crc(body));
    return out;
  };
  const png = (...extra: Uint8Array[]) => {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
    const idat = chunk("IDAT", [0x78, 0x9c, 0x63, 0, 1, 0, 0, 5, 0, 1]);
    const iend = chunk("IEND", []);
    const parts = [sig, ihdr, ...extra, idat, iend];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const chunkTypes = (b: Uint8Array) => {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out: string[] = [];
    for (let i = 8; i < b.length; ) { const len = v.getUint32(i); out.push(String.fromCharCode(...b.slice(i + 4, i + 8))); i += 12 + len; }
    return out;
  };

  it("PNG: text, EXIF and time chunks are removed, the picture chunks stay intact", () => {
    const dirty = png(chunk("tEXt", text("Author\0Jüri Õunapuu")), chunk("eXIf", text("EXIFDATA juri")), chunk("tIME", [7, 234, 10, 1, 12, 0, 0]), chunk("pHYs", [0, 0, 11, 19, 0, 0, 11, 19, 1]));
    const clean = stripImageMetadata(dirty, "image/png")!;
    expect(chunkTypes(clean)).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(Buffer.from(clean).toString("latin1")).not.toContain("EXIFDATA");
    expect(Buffer.from(clean).toString("latin1")).not.toContain("Author");
  });

  it("JPEG: EXIF/APPn/comment segments are removed, the image data stays", () => {
    const seg = (marker: number, data: number[]) => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data];
    const jpeg = new Uint8Array([0xff, 0xd8, ...seg(0xe0, text("JFIF\0")), ...seg(0xe1, text("Exif\0\0Jaan Tamm")), ...seg(0xed, text("Photoshop IPTC jaan")), ...seg(0xfe, text("comment juri")), ...seg(0xdb, [0, 1, 2, 3]), 0xff, 0xda, 0, 4, 1, 2, 7, 7, 7, 0xff, 0xd9]);
    const clean = stripImageMetadata(jpeg, "image/jpeg")!;
    const s = Buffer.from(clean).toString("latin1");
    for (const bad of ["Exif", "Jaan", "IPTC", "comment"]) expect(s).not.toContain(bad);
    expect([...clean.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...clean.slice(-2)]).toEqual([0xff, 0xd9]);
    expect(s).toContain("\u0007\u0007\u0007"); // scan data kept
  });

  it("formats that can't be cleaned (GIF, WebP) or anything unreadable are not sent at all", () => {
    expect(stripImageMetadata(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), "image/gif")).toBeNull();
    expect(stripImageMetadata(new Uint8Array([1, 2, 3]), "image/png")).toBeNull();
    expect(stripImageMetadata(new Uint8Array([1, 2, 3]), "image/jpeg")).toBeNull();
  });

  it("the prompt only ever carries cleaned images; a screenshot that can't be cleaned is left out with a note", () => {
    const dirty = png(chunk("tEXt", text("Author\0Jüri")));
    const ok = { name: "a.png", mime: "image/png", base64: Buffer.from(dirty).toString("base64") };
    const gif = { name: "b.gif", mime: "image/gif", base64: "R0lGODlh" };
    const built = buildPrompt({ taskTitle: "T", rows: [{ key: "k", keyNorm: "k", title: "t", row: null, options: ["a"], evidence: [] }], files: [], screenshots: [ok, gif], ctx: { student: juri }, vision: true });
    expect(built.images).toHaveLength(1);
    expect(Buffer.from(built.images[0].base64, "base64").toString("latin1")).not.toContain("Author");
    expect(built.trimmed.join(" ")).toMatch(/b\.gif/);
  });
});
