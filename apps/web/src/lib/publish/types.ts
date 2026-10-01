/** What publishing needs to know about the Moodle assignment (from `mod_assign_get_assignments`). */
export interface AssignmentInfo {
  assignId: number;
  /** Maximum grade in points; null when the assignment grades with a scale or has no grade at all. */
  maxGrade: number | null;
  kind: "points" | "scale" | "none";
  /** The assignment uses marking workflow: grades stay invisible to students until released in Moodle. */
  markingWorkflow: boolean;
}

export interface SaveGradeCall {
  courseMoodleId: number;
  assignId: number;
  userId: number;
  grade: number;
  feedback: string;
  /** "" = leave the workflow state alone. */
  workflowState: string;
}

/** The Moodle side of publishing: the real client in production, a fake in tests and e2e. */
export interface PublishPort {
  assignment(courseMoodleId: number, assignId: number): Promise<AssignmentInfo>;
  saveGrade(call: SaveGradeCall): Promise<void>;
}

export const WORKFLOW_STATES = ["", "readyforreview", "inreview", "readyforrelease", "released"] as const;
export type WorkflowState = (typeof WORKFLOW_STATES)[number];
