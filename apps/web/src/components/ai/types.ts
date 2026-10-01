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
  imagesSent?: number;
  usage?: { requests: number; last24h: number };
}

export interface AiHostConfig {
  /** The grader saved a key (otherwise the panel points to Profile → AI assistant). */
  hasKey: boolean;
  /** The model name is likely to take images; screenshots are offered. */
  vision: boolean;
  request: (sendScreenshots: boolean) => Promise<AiPanelResult>;
}
