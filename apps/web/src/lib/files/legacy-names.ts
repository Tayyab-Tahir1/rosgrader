import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { VIEW_DIR } from "./archive-extract";
import { uniqueSafeNames } from "./paths";

/**
 * `safeSegment` before S23: controls stripped *after* NFC, C1 controls and bidi characters kept. Only used to find
 * files cached under it.
 */
export function legacySafeSegment(name: string, fallback = "file"): string {
  const lead = (s: string) => s.trim().replace(/^[.\s]+/, "");
  const cleaned = lead(
    name
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/[\\/:*?"<>|]/g, "_"),
  );
  const bounded = cleaned.length > 200 ? lead(cleaned.slice(-200)) : cleaned;
  return bounded === "" ? fallback : bounded;
}

/** Written once a dir holds the current names: from then on an old name in it is never read as an old file. */
const MARKER = "names-s23";
const marker = (dir: string) => path.join(dir, VIEW_DIR, MARKER);

type Declared = { name: string; size: number };
const sizeOf = async (p: string) => {
  const st = await stat(p).catch(() => null);
  return st?.isFile() ? st.size : null;
};

/** Old and current names of `files` in one dir, or null when they are the same (nothing to adopt or mark). */
function mappings(files: Declared[]): { names: string[]; legacy: string[] } | null {
  const names = uniqueSafeNames(files.map((f) => f.name));
  const legacy = uniqueSafeNames(
    files.map((f) => f.name),
    (n) => legacySafeSegment(n),
  );
  return legacy.every((n, i) => n === names[i]) ? null : { names, legacy };
}

/** Mark a dir the app is about to download into as holding the current names (see MARKER). */
export async function markNamesCurrent(dir: string, files: Declared[]): Promise<void> {
  if (!mappings(files)) return;
  await mkdir(path.join(dir, VIEW_DIR), { recursive: true });
  await writeFile(marker(dir), "");
}

const adopting = new Map<string, Promise<void>>();

/**
 * Files cached before S23 may sit under their old names (a name with C1 / bidi characters, or a de-dup that shifted):
 * move them to the current ones, once per dir, so an archived course or a course without Moodle access still serves
 * them. Only a file of the size Moodle declared moves; anything else is downloaded again. All old files move aside
 * first, so a name that changed owner never serves another file's bytes; a file already under its current name wins.
 */
export function adoptLegacyNames(dir: string, files: Declared[]): Promise<void> {
  const m = mappings(files);
  if (!m) return Promise.resolve();
  const job = (adopting.get(dir) ?? Promise.resolve()).then(() => adopt(dir, files, m.names, m.legacy));
  const settled = job.catch(() => undefined);
  adopting.set(dir, settled);
  void settled.then(() => adopting.get(dir) === settled && adopting.delete(dir));
  return job;
}

async function adopt(dir: string, files: Declared[], names: string[], legacy: string[]): Promise<void> {
  if (!(await stat(dir).catch(() => null))?.isDirectory() || (await sizeOf(marker(dir))) !== null) return;
  const aside: { tmp: string; i: number }[] = [];
  for (const [i, f] of files.entries()) {
    if (legacy[i] === names[i] || (await sizeOf(path.join(dir, legacy[i]))) !== f.size) continue;
    const tmp = path.join(dir, `.${randomBytes(8).toString("hex")}.adopt`);
    await rename(path.join(dir, legacy[i]), tmp);
    aside.push({ tmp, i });
  }
  for (const { tmp, i } of aside) {
    if ((await sizeOf(path.join(dir, names[i]))) === files[i].size) await rm(tmp, { force: true });
    else await rename(tmp, path.join(dir, names[i]));
  }
  await markNamesCurrent(dir, files);
}
