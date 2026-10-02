import { copyFile, link, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { isInside, safeSegment } from "@/lib/files/paths";
import { peerDirName, peerStudentId } from "./report";

/** The version part of a peer's file name (dots would end it early, so they become underscores). */
export function peerVersionTag(version: string): string {
  return safeSegment(version, "v0").replace(/\./g, "_");
}

/** `student-<id>` → version tag, for the peer archives an analysis was given (see `preparePeers`). Others are skipped. */
export function peerVersionsOf(peerPaths: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of peerPaths) {
    const m = /^(student-\d+)\.([^.]+)\./.exec(path.basename(p));
    if (m && peerStudentId(m[1]) !== null) out[m[1]] = m[2];
  }
  return out;
}

/**
 * The checker names a peer after its file name up to the first dot, so each peer archive is exposed as
 * `${DATA_DIR}/peers/<taskId>/student-<id>.<version>.<ext>` (a hard link to the cached file, or a copy across
 * filesystems). Similarity entries then come back as `student-<id>`. Old versions of a student are removed.
 */
export async function preparePeers(dataDir: string, taskId: number, peers: { studentId: number; version: string; file: string }[]): Promise<string[]> {
  const dir = path.join(dataDir, "peers", String(taskId));
  await mkdir(dir, { recursive: true });
  const existing = new Set(await readdir(dir).catch(() => [] as string[]));
  const out: string[] = [];
  for (const p of peers) {
    const ext = path.extname(p.file).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".zip";
    const name = `${peerDirName(p.studentId)}.${peerVersionTag(p.version)}${ext}`;
    const target = path.join(dir, name);
    if (!isInside(dir, target)) continue;
    for (const old of existing) {
      if (old.startsWith(`${peerDirName(p.studentId)}.`) && old !== name) await rm(path.join(dir, old), { force: true });
    }
    if (!existing.has(name)) {
      try {
        await link(p.file, target);
      } catch {
        await copyFile(p.file, target);
      }
    }
    out.push(target);
  }
  return out;
}
