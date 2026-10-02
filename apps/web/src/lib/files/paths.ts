import path from "node:path";

/**
 * Turn an untrusted name (a student's file name, a package name) into a single safe path segment:
 * no separators, no leading dots, no control characters, bounded length.
 */
export function safeSegment(name: string, fallback = "file"): string {
  // leading dots go *after* trimming (" .x", NBSP / BOM + ".x") and again after bounding (a tail may start with one):
  // a cached name never starts with a dot, so the app's own `.rosgrader/` dir cannot be named by a student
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

/** `<dataDir>/submissions/<taskId>/<studentMoodleId>/<version>` — the checker's input directory. */
export function submissionDir(dataDir: string, taskId: number, studentMoodleId: number, version: string): string {
  return path.join(dataDir, "submissions", String(taskId), String(studentMoodleId), safeSegment(version, "v0"));
}

/** Assign each name a unique safe file name inside one directory (duplicates get `-2`, `-3`, …). */
export function uniqueSafeNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => {
    const base = safeSegment(n);
    let candidate = base;
    for (let i = 2; seen.has(candidate.toLowerCase()); i++) {
      const ext = path.extname(base);
      candidate = `${base.slice(0, base.length - ext.length)}-${i}${ext}`;
    }
    seen.add(candidate.toLowerCase());
    return candidate;
  });
}

/** True when `child` resolves inside `parent` (defence in depth after `safeSegment`). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}
