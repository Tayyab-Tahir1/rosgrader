/** Serializable view models the review page hands to the workspace client components. */
import type { MatchedRegion } from "@/lib/checker-client/regions";

export interface WsEntry {
  path: string;
  size: number;
  kind: "text" | "image" | "video" | "binary";
  /** A failing (fail) or doubtful (warn) check points into this file. */
  flag?: "fail" | "warn";
}

export interface WsEvidence {
  path: string;
  line: number | null;
  excerpt: string | null;
}

export interface WsCheck {
  id: string;
  title: string;
  status: "pass" | "fail" | "warn" | "skip" | "error";
  summary: string;
  optional: boolean;
  evidence: WsEvidence[];
}

export interface WsSimilarity {
  studentId: number;
  name: string;
  code: string | null;
  score: number;
  level: "flag" | "strong" | "none";
  sharedFiles: string[];
  /** Matched line ranges (checker ≥ 0.2.0; empty for older reports). */
  regions: MatchedRegion[];
  /** The peer resubmitted after this analysis: the match describes code that is gone until the student is re-analysed. */
  stale: boolean;
}

export interface WsAnalysis {
  state: "done" | "running" | "failed" | "not_run" | "no_spec" | "no_submission";
  message?: string;
  checks: WsCheck[];
  build: { status: string; reason: string; log: string; seconds: number } | null;
  /** Flagged peers only (at or above the task's flag threshold). */
  similarity: WsSimilarity[];
  /** How many other submissions matched below the threshold (not sent). */
  similarityBelow: number;
  flags: string[];
  packageName: string | null;
  detectedCode: string | null;
  finishedAt: string | null;
}

/** Match a checker evidence path (relative to its unpack root) to a file of the tree. */
export function entryFor(entries: WsEntry[], p: string): WsEntry | undefined {
  return entries.find((e) => e.path === p) ?? entries.find((e) => e.path.endsWith(`/${p}`) || p.endsWith(`/${e.path}`));
}
