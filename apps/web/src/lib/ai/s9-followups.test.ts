import { describe, expect, it } from "vitest";
import { stripImageMetadata } from "./image";
import { buildPrompt } from "./prompt";
import { redactText } from "./redact";

/** S9 Part A: items N3, N4, N7 and the letter-folding gap — each one reproduced before its fix. */
const row = (over: Partial<Parameters<typeof buildPrompt>[0]["rows"][number]> = {}) => ({ key: "k", keyNorm: "k", title: "Wheel layout", row: null, options: ["Yes", "No"], evidence: [], ...over });
const base = { taskTitle: "Task 2", screenshots: [] as never[], vision: false };

describe("N3: redaction stays linear on long runs", () => {
  it("builds a prompt from 8 files × 40 000 base64 characters in under 500 ms", () => {
    const files = Array.from({ length: 8 }, (_, i) => ({ path: `pkg/blob${i}.txt`, text: "QUJD".repeat(10_000) }));
    const t0 = performance.now();
    const built = buildPrompt({ ...base, rows: [row()], files, ctx: { student: { fullName: "Jaan Tamm", code: "123456" } } });
    expect(performance.now() - t0).toBeLessThan(500);
    expect(built.trimmed.join(" ")).toMatch(/shortened/);
  });

  it("still redacts ordinary emails, including long local parts up to the bound", () => {
    expect(redactText("a: jaan.tamm@students.example.test, b: x@y.ee", { student: {} })).toBe("a: <email>, b: <email>");
  });

  it("does not leak the head of an email whose local part is cut by the excerpt slice", () => {
    const text = `${"x ".repeat(1500)}jaan.tamm@students.example.test and more text`;
    const built = buildPrompt({ ...base, rows: [row()], files: [{ path: "a.py", text }], ctx: { student: { fullName: "Jaan Tamm" } } });
    expect(built.user).not.toMatch(/tamm|students\.example/i);
  });
});

describe("N4: teacher-authored text is not run through name redaction", () => {
  const classmate = { fullName: "Min-jun No", firstName: "Min-jun", lastName: "No", code: "333444" };
  const student = { fullName: "Jaan Tamm", firstName: "Jaan", lastName: "Tamm", code: "123456" };

  it("keeps options and titles that equal a classmate's short name part", () => {
    const built = buildPrompt({
      ...base,
      rows: [row({ title: "Does the node handle No input?", options: ["Yes", "No", "Not sure"] })],
      files: [],
      ctx: { student, others: [classmate] },
    });
    expect(built.user).toContain('"Yes" | "No" | "Not sure"');
    expect(built.user).toContain("Does the node handle No input?");
  });

  it("keeps a teacher option that spells the graded student's name, but the student's own files are still redacted", () => {
    const built = buildPrompt({ ...base, rows: [row({ options: ["Tamm", "Other"] })], files: [{ path: "a.py", text: "# Jaan Tamm\n" }], ctx: { student } });
    expect(built.user).toContain('"Tamm" | "Other"');
    expect(built.user).not.toMatch(/# Jaan/);
  });

  it("generic patterns still apply to teacher text (an email pasted into a row title)", () => {
    const built = buildPrompt({ ...base, rows: [row({ title: "Mail ta@school.example.test" })], files: [], ctx: { student } });
    expect(built.user).not.toContain("school.example.test");
  });

  it("two-letter parts of a classmate are never redacted, in submission text either", () => {
    expect(redactText("Answer: No, it fails. Min-jun No wrote it", { student, others: [classmate] })).toContain("Answer: No, it fails.");
  });

  it("two-letter parts of the graded student go only when next to another of their name parts", () => {
    const wei = { fullName: "Wei Li", firstName: "Wei", lastName: "Li", code: "234567" };
    const out = redactText("by Li Wei, Wei Li, li, Li-Wei; the Li-ion battery and li alone", { student: wei });
    expect(out).not.toMatch(/Li Wei|Wei Li|Li-Wei/i);
    expect(out).toContain("the Li-ion battery and li alone");
    expect(out).toContain("li,");
  });
});

describe("N7: JPEG is cut at the first EOI after the scan", () => {
  const seg = (marker: number, data: number[]) => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data];
  const text = (s: string) => [...s].map((c) => c.charCodeAt(0));

  it("drops everything after FFD9 (a hidden payload, an appended thumbnail, a second EXIF)", () => {
    const trailing = [...text("SECRET Jaan Tamm"), 0xff, 0xd8, ...seg(0xe1, text("Exif\0\0GPS")), 0xff, 0xd9];
    const jpeg = new Uint8Array([0xff, 0xd8, ...seg(0xdb, [0, 1, 2, 3]), 0xff, 0xda, 0, 4, 1, 2, 7, 7, 0xff, 0x00, 7, 0xff, 0xd0, 7, 0xff, 0xd9, ...trailing]);
    const clean = stripImageMetadata(jpeg, "image/jpeg")!;
    expect([...clean.slice(-2)]).toEqual([0xff, 0xd9]);
    expect(Buffer.from(clean).toString("latin1")).not.toMatch(/SECRET|Jaan|GPS/);
    // byte stuffing and restart markers inside the scan survive
    expect(Buffer.from(clean).includes(Buffer.from([0xff, 0x00, 7, 0xff, 0xd0]))).toBe(true);
  });

  it("a JPEG that never ends (no EOI) is not sent", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, ...seg(0xdb, [0, 1]), 0xff, 0xda, 0, 4, 1, 2, 7, 7, 7]);
    expect(stripImageMetadata(jpeg, "image/jpeg")).toBeNull();
  });
});

describe("folding: letters without a decomposed form", () => {
  const out = (t: string, student: { fullName: string }) => redactText(t, { student });

  it("Łukasz Wałęsa matches Lukasz Walesa and the other way round", () => {
    expect(out("Lukasz Walesa, LUKASZ WALESA, łukasz wałęsa", { fullName: "Łukasz Wałęsa" })).not.toMatch(/lukasz|walesa|łukasz|wałęsa/i);
    expect(out("Łukasz Wałęsa wrote this", { fullName: "Lukasz Walesa" })).not.toMatch(/Łukasz|Wałęsa/);
  });

  it("Søren Ørsted matches Soren Orsted", () => {
    expect(out("Soren Orsted; SØREN ØRSTED; søren ørsted", { fullName: "Søren Ørsted" })).not.toMatch(/soren|orsted|søren|ørsted/i);
    expect(out("Søren Ørsted", { fullName: "Soren Orsted" })).not.toMatch(/Søren|Ørsted/);
  });

  it("maps Đ ß Æ Œ Þ the way the brief lists them", () => {
    expect(out("Dorđe Strasse", { fullName: "Đorđe Straße" })).not.toMatch(/dorde|strasse/i);
    expect(out("Aegir Thor", { fullName: "Ægir Þór" })).not.toMatch(/aegir|thor/i);
    expect(out("Oeuvre", { fullName: "Œuvre Cøte" })).not.toMatch(/oeuvre/i);
  });
});
