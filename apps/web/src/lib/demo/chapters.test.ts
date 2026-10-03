import { describe, expect, it } from "vitest";
import { chaptersMarkdown, chaptersVtt, readmeTime, vttTime } from "./chapters";

const chapters = [
  { title: "1. Sign in", startMs: 0 },
  { title: "2. Connect Moodle", startMs: 12_345 },
  { title: "3. Load the sheet & <set> points", startMs: 75_000 },
];

describe("demo chapters", () => {
  it("formats WebVTT and README times", () => {
    expect(vttTime(0)).toBe("00:00:00.000");
    expect(vttTime(3_723_004)).toBe("01:02:03.004");
    expect(readmeTime(12_345)).toBe("0:12");
    expect(readmeTime(75_000)).toBe("1:15");
    expect(readmeTime(3_600_000)).toBe("60:00");
  });

  it("writes one chapter cue per step, each ending where the next starts and the last at the end of the video", () => {
    expect(chaptersVtt(chapters, 90_000)).toBe(
      [
        "WEBVTT",
        "",
        "1",
        "00:00:00.000 --> 00:00:12.345",
        "1. Sign in",
        "",
        "2",
        "00:00:12.345 --> 00:01:15.000",
        "2. Connect Moodle",
        "",
        "3",
        "00:01:15.000 --> 00:01:30.000",
        "3. Load the sheet & <set> points", // chapter titles are plain text: players show them as written
        "",
      ].join("\n"),
    );
  });

  it("refuses chapters that are out of order or past the end", () => {
    expect(() => chaptersVtt([chapters[1], chapters[0]], 90_000)).toThrow(/order/);
    expect(() => chaptersVtt([chapters[0], { ...chapters[1], startMs: chapters[0].startMs }], 90_000)).toThrow(/order/); // an empty cue
    expect(() => chaptersVtt(chapters, 70_000)).toThrow(/end/);
  });

  it("refuses a title that would break its cue (a line break or an arrow)", () => {
    expect(() => chaptersVtt([{ title: "two\nlines", startMs: 0 }], 1000)).toThrow(/title/);
    expect(() => chaptersVtt([{ title: "a --> b", startMs: 0 }], 1000)).toThrow(/title/);
  });

  it("lists the steps with their start times for the README", () => {
    expect(chaptersMarkdown(chapters)).toBe(["| Time | Step |", "| ---: | --- |", "| 0:00 | 1. Sign in |", "| 0:12 | 2. Connect Moodle |", "| 1:15 | 3. Load the sheet & <set> points |"].join("\n"));
  });
});
