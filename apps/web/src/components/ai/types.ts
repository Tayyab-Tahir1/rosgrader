export interface AiSuggestionView {
  /** The sheet unit this belongs to. */
  key: string;
  title: string;
  option: string;
  confidence: number;
  reason: string;
}

export interface AiPanelResult {
  error?: string;
  suggestions?: AiSuggestionView[];
  narrative?: string | null;
  rejected?: number;
  notes?: string[];
  provider?: string;
  model?: string;
  /** The saved model was no longer offered; this one answered and is saved for next time. */
  modelSwitch?: { from: string; to: string } | null;
  imagesSent?: number;
  usage?: { requests: number; last24h: number };
}

export interface AiHostConfig {
  /** The grader saved a key (otherwise the panel offers the one-step key setup). */
  hasKey: boolean;
  /** The model name is likely to take images; screenshots are offered. */
  vision: boolean;
  request: (sendScreenshots: boolean) => Promise<AiPanelResult>;
}
