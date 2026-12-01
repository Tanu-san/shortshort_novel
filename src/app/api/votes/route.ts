import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import type {
  ApiErrorResponse,
  CreateVoteRequest,
  CreateVoteResponse,
} from "@/types/novel";

export const maxDuration = 30;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof record.code === "string") return record.code;
  if (record.cause && typeof record.cause.code === "string") {
    return record.cause.code;
  }
  return undefined;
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

  let payload: Partial<CreateVoteRequest>;
  try {
    payload = (await req.json()) as Partial<CreateVoteRequest>;
  } catch {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "INVALID_JSON",
        error: "リクエスト形式が不正です。",
      },
      { status: 400 }
    );
  }

  const workId =
    typeof payload.workId === "string" ? payload.workId.trim() : "";
  const deviceId =
    typeof payload.deviceId === "string" ? payload.deviceId.trim() : "";

  if (!workId || !UUID_PATTERN.test(workId)) {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "INVALID_WORK_ID",
        error: "作品IDが不正です。",
      },
      { status: 400 }
    );
  }

  if (!deviceId) {
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "INVALID_DEVICE_ID",
        error: "端末IDが指定されていません。",
      },
      { status: 400 }
    );
  }

  try {
    const works = (await sql`
      SELECT id, device_id
      FROM works
      WHERE id = ${workId}
      LIMIT 1
    `) as Array<{ id: string; device_id: string }>;

    if (works.length === 0) {
      return NextResponse.json<ApiErrorResponse>(
        {
          code: "NOT_FOUND",
          error: "対象の作品が見つかりませんでした。",
        },
        { status: 404 }
      );
    }

    if (works[0].device_id === deviceId) {
      return NextResponse.json<ApiErrorResponse>(
        {
          code: "OWN_WORK",
          error: "自分の作品には投票できません。",
        },
        { status: 403 }
      );
    }

    try {
      await sql`
        INSERT INTO votes (work_id, device_id)
        VALUES (${workId}, ${deviceId})
      `;
    } catch (insertErr) {
      if (getPgErrorCode(insertErr) === "23505") {
        const countRows = (await sql`
          SELECT COUNT(*)::int AS vote_count
          FROM votes
          WHERE work_id = ${workId}
        `) as Array<{ vote_count: number }>;
        const latestCount = Number(countRows[0]?.vote_count) || 0;

        return NextResponse.json<ApiErrorResponse>(
          {
            code: "ALREADY_VOTED",
            error: "すでに投票済みです。",
            voteCount: latestCount,
          },
          { status: 409 }
        );
      }
      throw insertErr;
    }

    const countRows = (await sql`
      SELECT COUNT(*)::int AS vote_count
      FROM votes
      WHERE work_id = ${workId}
    `) as Array<{ vote_count: number }>;

    const voteCount = Number(countRows[0]?.vote_count) || 0;

    return NextResponse.json<CreateVoteResponse>(
      {
        workId,
        voteCount,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/votes] Database error:", err);
    return NextResponse.json<ApiErrorResponse>(
      {
        code: "SERVER_ERROR",
        error: "投票の記録に失敗しました。",
      },
      { status: 500 }
    );
  }
}
