import { NextResponse } from "next/server";
import {
  MAX_NOVEL_CHARS,
  countCharacters,
  findMissingThemes,
  formatMissingWordsMessage,
} from "@/lib/novelThemes";
import type {
  EvaluateErrorResponse,
  EvaluateRequest,
  EvaluationResult,
} from "@/types/novel";

export const preferredRegion = "hnd1";
export const maxDuration = 60;

const DISCOVER_TIMEOUT_MS = 8_000;
const PER_ATTEMPT_TIMEOUT_MS = 18_000;
const MAX_MODEL_CANDIDATES = 3;

function isValidScore(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 25
  );
}

function isDisallowedModel(name: string): boolean {
  const lower = name.toLowerCase();
  if (!lower.startsWith("gemini-")) return true;
  // gemini-2.5-flash は新規ユーザー提供終了のため明示的に除外
  if (lower === "gemini-2.5-flash" || lower.startsWith("gemini-2.5-flash-")) {
    return true;
  }
  // 旧世代・廃止済み・非テキスト生成特化モデルを除外
  if (
    lower.startsWith("gemini-1.") ||
    lower.startsWith("gemini-2.0") ||
    lower.includes("embedding") ||
    lower.includes("image") ||
    lower.includes("tts") ||
    lower.includes("audio") ||
    lower.includes("transcribe") ||
    lower.includes("omni") ||
    lower.includes("customtools") ||
    lower.includes("robotics") ||
    lower.includes("computer-use") ||
    lower.includes("deep-research") ||
    lower.includes("live") ||
    lower.includes("aqa")
  ) {
    return true;
  }
  return false;
}

function scoreModelPriority(name: string): number {
  const lower = name.toLowerCase();
  let score = 0;

  // Flash 系（特に軽量・低遅延な lite 系）を最優先
  if (lower.includes("flash")) {
    score += 100;
  }
  if (lower.includes("lite")) {
    score += 20;
  }

  // バージョン番号が大きいモデルを優先
  const versionMatch = lower.match(/^gemini-(\d+(?:\.\d+)?)/);
  if (versionMatch) {
    const versionNum = Number.parseFloat(versionMatch[1]);
    if (Number.isFinite(versionNum)) {
      score += versionNum * 10;
    }
  }

  // 安定版を preview/exp より優先
  if (lower.includes("preview") || lower.includes("exp")) score -= 15;
  if (lower.includes("latest")) score -= 2;

  return score;
}

/**
 * 現在の API キーで generateContent が利用可能なモデル一覧を動的取得し、Flash 系優先で並べる
 */
async function discoverAvailableModels(apiKey: string): Promise<string[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DISCOVER_TIMEOUT_MS);

  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
      {
        method: "GET",
        headers: {
          "x-goog-api-key": apiKey,
        },
        signal: controller.signal,
      }
    );

    if (!res.ok) return [];
    const data = await res.json();
    const models: Array<{
      name?: string;
      supportedGenerationMethods?: string[];
    }> = Array.isArray(data?.models) ? data.models : [];

    return models
      .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
      .map((m) => (m.name || "").replace(/^models\//, "").trim())
      .filter((name) => Boolean(name) && !isDisallowedModel(name))
      .sort((a, b) => scoreModelPriority(b) - scoreModelPriority(a));
  } catch {
    return [];
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Markdownコードフェンスや余分な前後テキストが付与されても最初の JSON オブジェクトを抜き出す
 */
function extractJsonObject(rawText: string): string {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

function validateEvaluationPayload(
  parsed: unknown
): { ok: true; data: EvaluationResult } | { ok: false; reason: string } {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "JSONオブジェクトではありません" };
  }

  const obj = parsed as Record<string, unknown>;
  const { mustUseScore, storyScore, surpriseScore, imageScore, comment } = obj;

  if (
    !isValidScore(mustUseScore) ||
    !isValidScore(storyScore) ||
    !isValidScore(surpriseScore) ||
    !isValidScore(imageScore)
  ) {
    return {
      ok: false,
      reason: `スコアが0〜25の整数範囲外です (${String(mustUseScore)}, ${String(
        storyScore
      )}, ${String(surpriseScore)}, ${String(imageScore)})`,
    };
  }

  if (typeof comment !== "string" || comment.trim().length === 0) {
    return { ok: false, reason: "講評テキストが空です" };
  }

  return {
    ok: true,
    data: {
      mustUseScore,
      storyScore,
      surpriseScore,
      imageScore,
      comment: comment.trim(),
    },
  };
}

function buildPrompt(themes: [string, string, string], novel: string): string {
  return `あなたはショートショート小説の選者です。
次の「必須3語（お題）」と「ショートショート小説（本文）」を読み、厳正に評価してください。

重要：出力は必ず JSON オブジェクトのみとし、JSON 以外の文字（前置き、補足、Markdown のコードフェンスなど）を一切出力しないでください。

評価観点（各0〜25の整数、4項目合計100点）：
- mustUseScore「必須3語の使い方」：3語がすべて使われ、無理なく物語に溶け込んでいるか。ただ並べただけ・言及だけは減点。
- storyScore「物語の起伏・展開」：短い中に起承転結の流れがあるか。途中で終わっている・単調なものは減点。
- surpriseScore「意外性」：読み手の予想を裏切る展開や結末、発想の飛躍があるか。ありきたりな着地は減点。
- imageScore「映像と余韻」：具体的な景色が浮かぶか、読み終わった後に余韻が残るか。
- comment：日本語100〜150字の講評（良い点と伸ばせる点を具体的に）。

出力する JSON 形式（キー名と型を厳守）：
{"mustUseScore":20,"storyScore":19,"surpriseScore":18,"imageScore":21,"comment":"日本語100〜150字の講評"}

必須3語（お題）：${themes.join("、")}
本文：
${novel}`;
}

async function callGeminiWithModel(params: {
  model: string;
  apiKey: string;
  prompt: string;
}): Promise<
  { ok: true; data: EvaluationResult } | { ok: false; reason: string }
> {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    PER_ATTEMPT_TIMEOUT_MS
  );
  const startedAt = Date.now();
  let stage = "fetch開始前";

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      params.model
    )}:generateContent`;

    stage = "fetch送信中";
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": params.apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: params.prompt }],
          },
        ],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 1024,
          responseMimeType: "application/json",
        },
      }),
    });

    stage = `HTTP ${res.status} 受信・本文読込中`;
    const rawBody = await res.text();

    if (!res.ok) {
      return {
        ok: false,
        reason: `[${params.model}] HTTP ${res.status}: ${rawBody.slice(0, 140)}`,
      };
    }

    stage = "JSONパース中";
    const geminiJson = JSON.parse(rawBody) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string; thought?: boolean }>;
        };
      }>;
    };

    const parts = geminiJson?.candidates?.[0]?.content?.parts ?? [];
    const textParts = parts
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text ?? "");
    const rawText = textParts.join("\n").trim();

    if (!rawText) {
      return {
        ok: false,
        reason: `[${params.model}] 応答テキストが空でした`,
      };
    }

    const cleanedJsonStr = extractJsonObject(rawText);
    const parsed: unknown = JSON.parse(cleanedJsonStr);
    const validated = validateEvaluationPayload(parsed);

    if (!validated.ok) {
      return {
        ok: false,
        reason: `[${params.model}] 応答検証エラー: ${validated.reason}`,
      };
    }

    return {
      ok: true,
      data: validated.data,
    };
  } catch (err) {
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const isTimeout = err instanceof Error && err.name === "AbortError";
    const msg =
      err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return {
      ok: false,
      reason: isTimeout
        ? `[${params.model}] ${elapsedSec}秒でタイムアウト（停止箇所: ${stage}）`
        : `[${params.model}] 例外（${stage} / ${msg}）`,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function POST(req: Request) {
  try {
    let body: Partial<EvaluateRequest>;
    try {
      body = (await req.json()) as Partial<EvaluateRequest>;
    } catch {
      return NextResponse.json<EvaluateErrorResponse>(
        { code: "SERVER_ERROR", error: "リクエスト形式が不正です。" },
        { status: 400 }
      );
    }

    const rawThemes = Array.isArray(body.themes) ? body.themes : [];
    const themes = rawThemes
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item.length > 0);

    if (themes.length !== 3) {
      return NextResponse.json<EvaluateErrorResponse>(
        { code: "INVALID_THEMES", error: "お題は3語指定してください。" },
        { status: 400 }
      );
    }

    const themeTuple: [string, string, string] = [
      themes[0],
      themes[1],
      themes[2],
    ];
    const novel = typeof body.novel === "string" ? body.novel.trim() : "";

    if (!novel) {
      return NextResponse.json<EvaluateErrorResponse>(
        { code: "EMPTY_NOVEL", error: "未完成" },
        { status: 400 }
      );
    }

    if (countCharacters(novel) > MAX_NOVEL_CHARS) {
      return NextResponse.json<EvaluateErrorResponse>(
        {
          code: "TOO_LONG",
          error: `本文は${MAX_NOVEL_CHARS}字以内で入力してください。`,
        },
        { status: 400 }
      );
    }

    // 必須3語の含有をサーバー側で確認し、不足があれば Gemini API を呼ばず返却
    const missingWords = findMissingThemes(novel, themeTuple);
    if (missingWords.length > 0) {
      return NextResponse.json<EvaluateErrorResponse>(
        {
          code: "MISSING_WORDS",
          missingWords,
          error: formatMissingWordsMessage(missingWords),
        },
        { status: 400 }
      );
    }

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json<EvaluateErrorResponse>(
        {
          code: "SERVER_ERROR",
          error: "サーバーに GEMINI_API_KEY が設定されていません。",
        },
        { status: 500 }
      );
    }

    const envModel = process.env.GEMINI_MODEL?.trim();
    const validEnvModel =
      envModel && !isDisallowedModel(envModel) ? envModel : null;

    const discovered = await discoverAvailableModels(apiKey);
    const candidates = Array.from(
      new Set([...(validEnvModel ? [validEnvModel] : []), ...discovered])
    ).slice(0, MAX_MODEL_CANDIDATES);

    if (candidates.length === 0) {
      return NextResponse.json<EvaluateErrorResponse>(
        {
          code: "SERVER_ERROR",
          error: "利用可能な Gemini モデルを取得できませんでした。",
        },
        { status: 500 }
      );
    }

    const prompt = buildPrompt(themeTuple, novel);
    const failureReasons: string[] = [];

    for (const model of candidates) {
      const attempt = await callGeminiWithModel({
        model,
        apiKey,
        prompt,
      });

      if (attempt.ok) {
        console.info(`[evaluate] Gemini model used: ${model}`);
        return NextResponse.json<EvaluationResult>(attempt.data, {
          headers: {
            "X-Gemini-Model": model,
          },
        });
      }

      failureReasons.push(attempt.reason);
    }

    return NextResponse.json<EvaluateErrorResponse>(
      {
        code: "SERVER_ERROR",
        error: `評価失敗（試行モデル: ${candidates.join(", ")}）→ ${failureReasons.join(" ／ ")}`,
      },
      { status: 500 }
    );
  } catch (err) {
    const detail =
      err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return NextResponse.json<EvaluateErrorResponse>(
      {
        code: "SERVER_ERROR",
        error: `予期しないサーバーエラー: ${detail}`,
      },
      { status: 500 }
    );
  }
}
