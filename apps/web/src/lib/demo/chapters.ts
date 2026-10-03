/** A step of a demo video: its caption and when it starts, in ms from the start of the recording. */
export interface Chapter {
  title: string;
  startMs: number;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** `HH:MM:SS.mmm`, as WebVTT cue times are written. */
export function vttTime(ms: number): string {
  const whole = Math.max(0, Math.round(ms));
  const h = Math.floor(whole / 3_600_000);
  const m = Math.floor((whole % 3_600_000) / 60_000);
  const s = Math.floor((whole % 60_000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(whole % 1000, 3)}`;
}

/** `M:SS` for the README's step list. */
export function readmeTime(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

/**
 * WebVTT chapter cues: each step runs until the next one starts, the last until the end of the video. Chapter titles
 * are plain text (players show them as written), so they are not escaped — only a line break or "-->" could break a cue.
 */
export function chaptersVtt(chapters: readonly Chapter[], durationMs: number): string {
  chapters.forEach((c, i) => {
    if (/[\r\n]|-->/.test(c.title)) throw new Error(`Chapter title "${c.title}" has a line break or "-->".`);
    if (i > 0 && c.startMs <= chapters[i - 1].startMs) throw new Error(`Chapters out of order at "${c.title}".`);
  });
  if (chapters.length > 0 && chapters.at(-1)!.startMs >= durationMs) throw new Error("The last chapter starts after the end of the video.");
  const cues = chapters.map((c, i) => [String(i + 1), `${vttTime(c.startMs)} --> ${vttTime(chapters[i + 1]?.startMs ?? durationMs)}`, c.title, ""].join("\n"));
  return ["WEBVTT", "", ...cues].join("\n");
}

/** A Markdown table of the steps and their start times. */
export function chaptersMarkdown(chapters: readonly Chapter[]): string {
  return ["| Time | Step |", "| ---: | --- |", ...chapters.map((c) => `| ${readmeTime(c.startMs)} | ${c.title.replace(/\|/g, "\\|")} |`)].join("\n");
}
