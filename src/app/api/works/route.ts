import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  MAX_NOVEL_CHARS,
  countCharacters,
  findMissingThemes,
  formatMissingWordsMessage,
  getDailyThemes,
} from "@/lib/novelThemes";
import type {
  ApiErrorResponse,
  CreateWorkRequest,
  CreateWorkResponse,
  WorkItem,
  WorksListResponse,
} from "@/types/novel";

export const maxDuration = 30;

const MAX_AUTHOR_NAME_CHARS = 20;

function isValidScore(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 25
  );
}

function normalizeAuthorName(raw: unknown): string {
  if (typeof raw !== "string") return "名無し";
  const trimmed = raw.trim();
  if (!trimmed) return "名無し";
  const chars = Array.from(trimmed);
  if (chars.length > MAX_AUTHOR_NAME_CHARS) {
    return chars.slice(0, MAX_AUTHOR_NAME_CHARS).join("");
  }
  return trimmed;
}

interface WorkQueryRow {
  id: string;
  date: string;
  themes: string[];
  body: string;
  must_use_score: number;
  story_score: number;
  surprise_score: number;
  image_score: number;
  total_score: number;
  comment: string;
  author_name: string;
  device_id: string;
  created_at: string | Date;
  vote_count: number;
  has_voted: boolean;
}

export async function GET(req: Request) {
  const daily = getDailyThemes();
  const sql = getDb();

  if (!sql) {
    return NextResponse.json<WorksListResponse>(
      {
        dbConfigured: false,
        dateKey: daily.dateKey,
        works: [],
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  try {
    const { searchParams } = new URL(req.url);
    const deviceId = (searchParams.get("deviceId") ?? "").trim();

    const rows = (await sql`
      SELECT
        w.id,
        w.date,
        w.themes,
        w.body,
        w.must_use_score,
        w.story_score,
        w.surprise_score,
        w.image_score,
        w.total_score,
        w.comment,
        w.author_name,
        w.device_id,
        w.created_at,
        COUNT(v.id)::int AS vote_count,
        COALESCE(BOOL_OR(v.device_id = ${deviceId}), false) AS has_voted
      FROM works w
      LEFT JOIN votes v ON v.work_id = w.id
      WHERE w.date = ${daily.dateKey}
      GROUP BY w.id
      ORDER BY w.created_at DESC
    `) as WorkQueryRow[];

    const works: WorkItem[] = rows.map((row) => ({
      id: String(row.id),
      date: String(row.date),
      themes: Array.isArray(row.themes) ? row.themes.map(String) : [],
      body: String(row.body),
      mustUseScore: Number(row.must_use_score),
      storyScore: Number(row.story_score),
      surpriseScore: Number(row.surprise_score),
      imageScore: Number(row.image_score),
      totalScore: Number(row.total_score),
      comment: String(row.comment),
      authorName: String(row.author_name || "名無し"),
      createdAt:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : String(row.created_at),
      voteCount: Number(row.vote_count) || 0,
      hasVoted: deviceId.length > 0 && Boolean(row.has_voted),
      isOwn: deviceId.length > 0 && row.device_id === deviceId,
    }));

    return NextResponse.json<WorksListResponse>(
      {
        dbConfigured: true,
        dateKey: daily.dateKey,
        works,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    console.error("[GET /api/works] Database error:", err);
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "SERVER_ERROR",
        error: "投稿一覧の取得に失敗しました。",
      },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}

export async function POST(req: Request) {
  const sql = getDb();
  if (!sql) {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "DB_NOT_CONFIGURED",
        error: "準備中",
      },
      { status: 503 }
    );
  }

  let payload: Partial<CreateWorkRequest>;
  try {
    payload = (await req.json()) as Partial<CreateWorkRequest>;
  } catch {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "INVALID_JSON",
        error: "リクエスト形式が不正です。",
      },
      { status: 400 }
    );
  }

  const deviceId =
    typeof payload.deviceId === "string" ? payload.deviceId.trim() : "";
  if (!deviceId) {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "INVALID_DEVICE_ID",
        error: "端末IDが指定されていません。",
      },
      { status: 400 }
    );
  }

  const novelBody = typeof payload.body === "string" ? payload.body.trim() : "";
  const charLength = countCharacters(novelBody);
  if (charLength < 1 || charLength > MAX_NOVEL_CHARS) {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "INVALID_BODY_LENGTH",
        error: `本文は1〜${MAX_NOVEL_CHARS}字で入力してください。`,
      },
      { status: 400 }
    );
  }

  // date と themes はクライアントから受け取らず、サーバー側で Asia/Tokyo 基準で再計算する
  const daily = getDailyThemes();
  const missingWords = findMissingThemes(novelBody, daily.words);
  if (missingWords.length > 0) {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "MISSING_WORDS",
        error: formatMissingWordsMessage(missingWords),
      },
      { status: 400 }
    );
  }

  const { mustUseScore, storyScore, surpriseScore, imageScore } = payload;
  if (
    !isValidScore(mustUseScore) ||
    !isValidScore(storyScore) ||
    !isValidScore(surpriseScore) ||
    !isValidScore(imageScore)
  ) {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "INVALID_SCORES",
        error: "各スコアは0〜25の整数で指定してください。",
      },
      { status: 400 }
    );
  }

  const comment =
    typeof payload.comment === "string" ? payload.comment.trim() : "";
  if (!comment) {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "INVALID_COMMENT",
        error: "AI講評が指定されていません。",
      },
      { status: 400 }
    );
  }

  const totalScore = mustUseScore + storyScore + surpriseScore + imageScore;
  const authorName = normalizeAuthorName(payload.authorName);

  try {
    const inserted = (await sql`
      INSERT INTO works (
        date,
        themes,
        body,
        must_use_score,
        story_score,
        surprise_score,
        image_score,
        total_score,
        comment,
        author_name,
        device_id
      )
      VALUES (
        ${daily.dateKey},
        ${daily.words},
        ${novelBody},
        ${mustUseScore},
        ${storyScore},
        ${surpriseScore},
        ${imageScore},
        ${totalScore},
        ${comment},
        ${authorName},
        ${deviceId}
      )
      RETURNING id
    `) as Array<{ id: string }>;

    const createdId = inserted[0]?.id ? String(inserted[0].id) : "";
    if (!createdId) {
      throw new Error("INSERT succeeded without returning id");
    }

    return NextResponse.json<CreateWorkResponse>(
      { id: createdId },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/works] Database error:", err);
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "SERVER_ERROR",
        error: "作品の保存に失敗しました。時間をおいてもう一度お試しください。",
      },
      { status: 500 }
    );
  }
}
