import type { RotationLevel } from "@/lib/allocation/rotation-level";
import type { RotationEntryView } from "./RotationCard";

export interface PreviewView {
  taskId: number;
  kind: "distribute" | "distribute_new" | "rebalance";
  fingerprint: string;
  summary: string;
  repeats: number;
  repeatsByLevel: Record<RotationLevel, number>;
  extras: string[];
  graders: { id: number; name: string; before: number; after: number; target: number }[];
  assignments: { student: string; grader: string; repeat: boolean; level: RotationLevel | null }[];
  unassigned: string[];
}

export type PreviewState = { preview?: PreviewView; applied?: number; error?: string };
export type ReassignState = { ok?: boolean; error?: string; needsConfirm?: boolean };

export interface BoardGraderView {
  id: number;
  name: string;
  initials: string;
  isAdmin: boolean;
  isMe: boolean;
  load: number;
  graded: number;
  target: number;
}

export interface StudentRotation {
  /** graderId → closest distance at which they graded the student (1 = previous task; S27 levels). */
  pairs: Record<number, number>;
  /** graderId → hover-card entries for that grader. */
  byGrader: Record<number, RotationEntryView[]>;
  /** "Task 1, 2" per grader id. */
  labels: Record<number, string>;
  /** S46: graderId → their closest pair is an allocation not graded yet ("assigned", not "graded"). */
  assigned: Record<number, boolean>;
}

export interface BoardRowView {
  studentId: number;
  name: string;
  code: string | null;
  graderId: number;
  state: "to-do" | "in-progress" | "graded";
  late: boolean;
  /** S27: done by an imported responses-sheet grading (no app grade); the admin can leave it with its grader. */
  gradedOnSheet?: boolean;
  /** S52: nothing handed in — nothing to grade (move it back or leave it). */
  nothingSubmitted?: boolean;
  rotation: StudentRotation;
}

export interface PoolEntryView {
  studentId: number;
  name: string;
  code: string | null;
  kind: "dropped" | "orphaned" | "new";
  late: boolean;
  badge: string | null;
  droppedBy: number | null;
  rotation: StudentRotation;
}
