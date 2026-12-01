export type GamePhase = "writing" | "evaluating" | "result" | "error";

export interface DailyThemes {
  dateKey: string;
  dateLabel: string;
  words: [string, string, string];
}

export interface EvaluateRequest {
  themes: [string, string, string];
  novel: string;
}

export interface EvaluationResult {
  mustUseScore: number; // 0-25 integer
  storyScore: number; // 0-25 integer
  surpriseScore: number; // 0-25 integer
  imageScore: number; // 0-25 integer
  comment: string; // Japanese 100-150 chars
}

export interface EvaluateErrorResponse {
  error: string;
  code?: "EMPTY_NOVEL" | "TOO_LONG" | "INVALID_THEMES" | "MISSING_WORDS" | "SERVER_ERROR";
  missingWords?: string[];
}
