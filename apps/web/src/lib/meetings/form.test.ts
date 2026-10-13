import { describe, expect, it } from "vitest";
import { parseMeetingForm } from "./form";

const formOf = (entries: [string, string | File][]) => {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
};

describe("parseMeetingForm", () => {
  it("reads fields, every comment box, new files and files to remove", async () => {
    const parsed = await parseMeetingForm(
      formOf([
        ["meetingDate", "2026-10-12"],
        ["taskId", ""],
        ["attended", "yes"],
        ["score", "9"],
        ["note", "a"],
        ["note", ""],
        ["note", "b"],
        ["file", new File(["%PDF-1"], "x.pdf", { type: "application/pdf" })],
        ["file", new File([], "empty.png")],
        ["removeFile", "4"],
        ["removeFile", "nope"],
      ]),
    );
    expect(parsed.input).toEqual({ meetingDate: "2026-10-12", taskId: null, attended: true, score: 9, notes: ["a", "", "b"] });
    expect(parsed.files.map((f) => [f.name, f.bytes.byteLength])).toEqual([["x.pdf", 6]]);
    expect(parsed.removeFileIds).toEqual([4]);
  });

  it("refuses a missing attendance and malformed numbers", async () => {
    await expect(parseMeetingForm(formOf([["meetingDate", "2026-10-12"]]))).rejects.toThrow("Choose Attended or Absent");
    await expect(parseMeetingForm(formOf([["attended", "no"], ["taskId", "1; drop"]]))).rejects.toThrow("Choose a task");
    await expect(parseMeetingForm(formOf([["attended", "yes"], ["score", "-1"]]))).rejects.toThrow("0 to 10");
  });
});
