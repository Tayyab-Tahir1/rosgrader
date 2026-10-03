/**
 * Turns the raw demo recordings (test-results/demo/<name>.webm + .chapters.json, from e2e/demo/*.spec.ts) into
 * public/demo/<name>.mp4 (H.264, under the size budget) and <name>.vtt chapters, and writes the step tables into
 * docs/demo/README.md. Run by e2e/demo/record.sh; needs ffmpeg/ffprobe on the PATH.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Chapter, chaptersMarkdown, chaptersVtt, readmeTime } from "@/lib/demo/chapters";
import { RAW_DIR } from "./recorder";

const PUBLIC = path.resolve(__dirname, "../../public/demo");
const README = path.resolve(__dirname, "../../../../docs/demo/README.md");
const BUDGET = 12 * 1024 * 1024;
const NAMES = ["admin", "grader"] as const;

const seconds = (file: string) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" }).trim());

function encode(name: string): { durationMs: number; bytes: number; chapters: Chapter[] } {
  const raw = path.join(RAW_DIR, `${name}.webm`);
  const meta = JSON.parse(readFileSync(path.join(RAW_DIR, `${name}.chapters.json`), "utf8")) as { chapters: Chapter[] };
  const out = path.join(PUBLIC, `${name}.mp4`);
  let bytes = Infinity;
  // screen recordings compress well; raise the CRF (lower quality) only until the file fits
  for (let crf = 28; crf <= 40 && bytes > BUDGET; crf += 3) {
    execFileSync("ffmpeg", ["-y", "-v", "error", "-i", raw, "-vf", "fps=15", "-c:v", "libx264", "-preset", "slow", "-crf", String(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", out]);
    bytes = statSync(out).size;
  }
  if (bytes > BUDGET) throw new Error(`${name}.mp4 is ${bytes} bytes, over the ${BUDGET}-byte budget.`);
  const durationMs = Math.round(seconds(out) * 1000);
  // the poster the About page shows before playing: a frame from the first step
  execFileSync("ffmpeg", ["-y", "-v", "error", "-ss", "6", "-i", out, "-frames:v", "1", "-vf", "scale=960:-2", "-q:v", "5", path.join(PUBLIC, `${name}.jpg`)]);
  writeFileSync(path.join(PUBLIC, `${name}.vtt`), chaptersVtt(meta.chapters, durationMs));
  return { durationMs, bytes, chapters: meta.chapters };
}

mkdirSync(PUBLIC, { recursive: true });
const done = NAMES.filter((n) => existsSync(path.join(RAW_DIR, `${n}.webm`))).map((name) => ({ name, ...encode(name) }));
let readme = readFileSync(README, "utf8");
for (const v of done) {
  const block = `<!-- ${v.name}:start -->\n_Length ${readmeTime(v.durationMs)} · ${(v.bytes / 1024 / 1024).toFixed(1)} MB_\n\n${chaptersMarkdown(v.chapters)}\n<!-- ${v.name}:end -->`;
  readme = readme.replace(new RegExp(`<!-- ${v.name}:start -->[\\s\\S]*?<!-- ${v.name}:end -->`), block);
  console.log(`${v.name}.mp4: ${readmeTime(v.durationMs)}, ${(v.bytes / 1024 / 1024).toFixed(1)} MB, ${v.chapters.length} chapters`);
}
writeFileSync(README, readme);
