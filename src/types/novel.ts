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

export interface CreateWorkRequest {
  body: string;
  authorName?: string;
  deviceId: string;
  mustUseScore: number;
  storyScore: number;
  surpriseScore: number;
  imageScore: number;
  comment: string;
}

export interface CreateWorkResponse {
  id: string;
}

export interface WorkItem {
  id: string;
  date: string;
  themes: string[];
  body: string;
  mustUseScore: number;
  storyScore: number;
  surpriseScore: number;
  imageScore: number;
  totalScore: number;
  comment: string;
  authorName: string;
  createdAt: string;
  voteCount: number;
  hasVoted: boolean;
  isOwn: boolean;
}

export interface WorksListResponse {
  dbConfigured: boolean;
  dateKey: string;
  works: WorkItem[];
}

export interface CreateVoteRequest {
  workId: string;
  deviceId: string;
}

export interface CreateVoteResponse {
  workId: string;
  voteCount: number;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
  voteCount?: number;
}
