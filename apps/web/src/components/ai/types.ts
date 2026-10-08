import type { AiRunSuggestion } from "@/lib/ai/run-types";

export type AiSuggestionView = AiRunSuggestion;

export interface AiPanelResult {
  error?: string;
  suggestions?: AiSuggestionView[];
  rejected?: number;
  notes?: string[];
  provider?: string;
  model?: string;
  /** The saved model was no longer offered; this one answered and is saved for next time. */
  modelSwitch?: { from: string; to: string } | null;
  imagesSent?: number;
  usage?: { requests: number; last24h: number };
  /** When the run was made (ISO). */
  ranAt?: string;
}

export interface AiHostConfig {
  /** The grader saved a key (otherwise the panel offers the one-step key setup). */
  hasKey: boolean;
  /** The model name is likely to take images; "Run again with screenshots" is offered. */
  vision: boolean;
  /** The analysis of the current submission is done, so a run can be made (the first one starts on its own). */
  ready: boolean;
  /** What a run waits for until `ready`: the checker's analysis, or (a task without checks, S41) the submission's files. */
  waitingFor?: "analysis" | "files";
  /** A draft was saved before this open: a row holding the checker's answer may be the grader's own choice. */
  hadDraft: boolean;
  /** The run kept from an earlier open of this submission version, shown again instead of asking. */
  kept: AiPanelResult | null;
  /** `automatic`: the first-open run (never with screenshots; answered from the kept run when there is one). */
  request: (opts: { screenshots: boolean; automatic: boolean }) => Promise<AiPanelResult>;
}
