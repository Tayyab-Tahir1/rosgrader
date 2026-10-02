import type { WsSimilarity } from "@/components/workspace/types";

/** A flagged peer as the copy-review UI needs it. */
export type CopyPeer = Pick<WsSimilarity, "studentId" | "name" | "code" | "score" | "level">;

/** What a button asks the compare view to open. `file` is a tree path (or a plain shared-file name). */
export interface CompareRequest {
  peers: number[];
  file: string;
  /** Scroll this student's column to this line. */
  line?: number | null;
}

export const MAX_COLUMNS_PEERS = 3;

/** Strongest first, then by id; the compare view shows at most three peers at a time. */
export function strongestPeers<T extends { studentId: number; score: number }>(peers: T[], limit = MAX_COLUMNS_PEERS): T[] {
  return [...peers].sort((a, b) => b.score - a.score || a.studentId - b.studentId).slice(0, limit);
}
