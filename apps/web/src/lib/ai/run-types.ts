/** S40: one AI answer for a sheet row, as stored with the run and shown in the panel (client-safe). */
export interface AiRunSuggestion {
  /** The sheet unit this belongs to. */
  key: string;
  title: string;
  /** One of the row's options, exactly as the sheet spells it. */
  option: string;
  confidence: number;
  reason: string;
}

/** What an AI run returned, kept per task, student and grader so a reopened sheet doesn't ask again. */
export interface StoredAiRun {
  suggestions: AiRunSuggestion[];
  rejected: number;
  notes: string[];
  provider: string;
  model: string;
  imagesSent: number;
}
