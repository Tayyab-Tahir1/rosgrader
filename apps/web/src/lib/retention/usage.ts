import { existsSync, readFileSync } from "node:fs";
import { stat, statfs } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { isE2eSeamEnabled } from "@/lib/env/e2e-seam";
import { analysisRuns } from "@/lib/db/schema";
import { treeBytes } from "./disk";

/** Admins see a warning from this much disk use. */
export const DISK_WARN_PERCENT = 80;

export interface DiskInfo {
  totalBytes: number;
  freeBytes: number;
  /** Used share of the space available to this user (0–100). */
  usedPercent: number;
}

export interface StorageUsage {
  categories: { key: "submissions" | "media" | "reports" | "database" | "backups" | "temp"; label: string; bytes: number }[];
  disk: DiskInfo | null;
}

/**
 * e2e only (E2E_FAKE_DISK=1 with isE2eSeamEnabled: never in production): `<DATA_DIR>/e2e-disk.json` =
 * `{ "usedPercent": n }` stands in for the real file system, so the 80 % banner can be shown without filling a disk.
 */
function fakeDisk(dataDir: string): DiskInfo | null {
  if (!isE2eSeamEnabled() || process.env.E2E_FAKE_DISK !== "1") return null;
  const file = path.join(dataDir, "e2e-disk.json");
  if (!existsSync(file)) return null;
  const usedPercent = Number((JSON.parse(readFileSync(file, "utf8")) as { usedPercent?: unknown }).usedPercent);
  if (!Number.isFinite(usedPercent)) return null;
  const totalBytes = 100 * 1024 ** 3;
  return { totalBytes, freeBytes: Math.round(totalBytes * (1 - usedPercent / 100)), usedPercent };
}

/** Free space on the file system holding DATA_DIR; null if it cannot be read. */
export async function diskInfo(dataDir: string): Promise<DiskInfo | null> {
  const fake = fakeDisk(dataDir);
  if (fake) return fake;
  try {
    const s = await statfs(dataDir);
    const used = (s.blocks - s.bfree) * s.bsize;
    const avail = s.bavail * s.bsize;
    const usable = used + avail;
    return { totalBytes: s.blocks * s.bsize, freeBytes: avail, usedPercent: usable > 0 ? Math.round((used / usable) * 1000) / 10 : 0 };
  } catch {
    return null;
  }
}

const fileBytes = async (p: string) => (await stat(p).catch(() => null))?.size ?? 0;

/** Disk use per category for Admin → Storage. `sharedDir` holds `backups/` (DATA_DIR's parent on the server). */
export async function storageUsage(db: Pick<Db, "select">, dataDir: string, sharedDir = path.dirname(path.resolve(dataDir))): Promise<StorageUsage> {
  const dbFile = path.join(dataDir, "rosgrader.sqlite");
  const reports = db.select({ bytes: sql<number>`coalesce(sum(length(cast(${analysisRuns.report} as blob))), 0)` }).from(analysisRuns).get()?.bytes ?? 0;
  const [submissions, peers, media, backups, temp, main, wal] = await Promise.all([
    treeBytes(path.join(dataDir, "submissions")),
    treeBytes(path.join(dataDir, "peers")),
    treeBytes(path.join(dataDir, "media")),
    treeBytes(path.join(sharedDir, "backups")),
    treeBytes(path.join(dataDir, "tmp")),
    fileBytes(dbFile),
    fileBytes(`${dbFile}-wal`),
  ]);
  return {
    categories: [
      { key: "submissions", label: "Submission files", bytes: submissions + peers },
      { key: "media", label: "Grading-sheet media", bytes: media },
      { key: "reports", label: "Analysis reports (in the database)", bytes: reports },
      { key: "database", label: "Database", bytes: main + wal },
      { key: "backups", label: "Database backups", bytes: backups },
      { key: "temp", label: "Temporary files", bytes: temp },
    ],
    disk: await diskInfo(dataDir),
  };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}
