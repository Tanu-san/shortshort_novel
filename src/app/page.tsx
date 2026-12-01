"use client";

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  MAX_NOVEL_CHARS,
  countCharacters,
  getDailyThemes,
} from "@/lib/novelThemes";
import type {
  DailyThemes,
  EvaluateErrorResponse,
  EvaluationResult,
  GamePhase,
} from "@/types/novel";

const EVAL_CLIENT_TIMEOUT_MS = 55_000;

const emptySubscribe = () => () => {};
let cachedDailyThemes: DailyThemes | null = null;

function getClientDailySnapshot(): DailyThemes {
  const current = getDailyThemes();
  if (!cachedDailyThemes || cachedDailyThemes.dateKey !== current.dateKey) {
    cachedDailyThemes = current;
  }
  return cachedDailyThemes;
}

function getServerDailySnapshot(): DailyThemes | null {
  return null;
}

export default function HomePage() {
  const daily = useSyncExternalStore(
    emptySubscribe,
    getClientDailySnapshot,
    getServerDailySnapshot
  );
  const [phase, setPhase] = useState<GamePhase>("writing");
  const [novelText, setNovelText] = useState<string>("");
  const [finalNovel, setFinalNovel] = useState<string>("");
  const [validationMessage, setValidationMessage] = useState<string | null>(
    null
  );
  const [missingWords, setMissingWords] = useState<string[]>([]);
  const [result, setResult] = useState<EvaluationResult | null>(null);
  const [evalErrorDetail, setEvalErrorDetail] = useState<string | null>(null);
  const [postNotice, setPostNotice] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const charCount = useMemo(() => countCharacters(novelText), [novelText]);
  const isOverLimit = charCount > MAX_NOVEL_CHARS;

  const usedWordSet = useMemo(() => {
    if (!daily) return new Set<string>();
    return new Set(daily.words.filter((word) => novelText.includes(word)));
  }, [daily, novelText]);

  const totalScore = useMemo(() => {
    if (!result) return 0;
    return (
      result.mustUseScore +
      result.storyScore +
      result.surpriseScore +
      result.imageScore
    );
  }, [result]);

  const requestEvaluation = useCallback(
    async (textToEvaluate: string, themesToEvaluate: [string, string, string]) => {
      setPhase("evaluating");
      setValidationMessage(null);
      setMissingWords([]);
      setEvalErrorDetail(null);
      setPostNotice(null);

      const controller = new AbortController();
      const timeoutId = window.setTimeout(
        () => controller.abort(),
        EVAL_CLIENT_TIMEOUT_MS
      );

      try {
        const res = await fetch("/api/evaluate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            themes: themesToEvaluate,
            novel: textToEvaluate,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as Partial<
          EvaluationResult & EvaluateErrorResponse
        >;

        if (!res.ok) {
          if (res.status === 400 && payload.code === "MISSING_WORDS") {
            setValidationMessage(
              typeof payload.error === "string"
                ? payload.error
                : "必須の言葉が使われていません"
            );
            setMissingWords(
              Array.isArray(payload.missingWords) ? payload.missingWords : []
            );
            setPhase("writing");
            window.setTimeout(() => {
              textareaRef.current?.focus();
            }, 20);
            return;
          }

          if (res.status === 400 && payload.code === "EMPTY_NOVEL") {
            setValidationMessage("未完成");
            setMissingWords([]);
            setPhase("writing");
            return;
          }

          const serverError =
            typeof payload.error === "string" ? payload.error : "";
          setEvalErrorDetail(serverError || null);
          setPhase("error");
          return;
        }

        const evalData = payload as EvaluationResult;
        setResult(evalData);
        setPhase("result");
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          setEvalErrorDetail("通信がタイムアウトしました。");
        }
        setPhase("error");
      } finally {
        window.clearTimeout(timeoutId);
      }
    },
    []
  );

  const handleSubmit = () => {
    if (!daily || phase !== "writing" || isOverLimit) return;

    const trimmed = novelText.trim();
    if (!trimmed) {
      setValidationMessage("未完成");
      setMissingWords([]);
      textareaRef.current?.focus();
      return;
    }

    setFinalNovel(trimmed);
    requestEvaluation(trimmed, daily.words);
  };

  const handleRetryEvaluation = () => {
    if (!daily || !finalNovel) return;
    requestEvaluation(finalNovel, daily.words);
  };

  const handleBackToEdit = () => {
    setResult(null);
    setEvalErrorDetail(null);
    setPostNotice(null);
    setPhase("writing");
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 20);
  };

  const handleWriteAgain = () => {
    setNovelText("");
    setFinalNovel("");
    setValidationMessage(null);
    setMissingWords([]);
    setResult(null);
    setEvalErrorDetail(null);
    setPostNotice(null);
    setPhase("writing");
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 20);
  };

  const handlePlaceholderAction = (label: string) => {
    setPostNotice(`準備中（${label}は第2段階で追加予定です）`);
  };

  const isEditorLocked = phase !== "writing";

  return (
    <div className="wrap">
      <div className="diag" aria-hidden="true" />
      <div className="side-vertical" aria-hidden="true">
        ショートショート
      </div>

      <header className="site-header">
        <div className="title-stack">
          <span className="title-tag">制限式</span>
          <h1 className="title-main">
            <span>ショートショート</span>
            <span className="title-accent">小説</span>
          </h1>
        </div>
        <div className="header-meta">
          <span className="title-sub">KOTOBA × SHORT-SHORT × 400CHARS</span>
          <div className="date-badge">
            {daily ? daily.dateLabel : "---- / -- / --"}
          </div>
        </div>
      </header>

      <section className="theme-zone" aria-label="今日のお題">
        <div className="theme-block-accent" aria-hidden="true" />
        <div className="theme-card">
          <div className="theme-label">今日ノお題（必須3語・全員共通）</div>
          <div className="theme-words">
            {(daily ? daily.words : ["---", "---", "---"]).map((word, idx) => {
              const isUsed = daily ? usedWordSet.has(word) : false;
              const isMissing = missingWords.includes(word);
              return (
                <div
                  key={`${idx}-${word}`}
                  className={`theme-word-tile tile-${idx + 1} ${
                    isUsed ? "used" : ""
                  } ${isMissing ? "missing" : ""}`}
                >
                  <span className="theme-word-num">0{idx + 1}</span>
                  <span className="theme-word-text">{word}</span>
                  {isUsed && <span className="theme-word-check">済</span>}
                </div>
              );
            })}
          </div>
          <div className="theme-sub">
            3つの言葉をすべて使って、400字以内の物語を書く
          </div>
        </div>
      </section>

      <section className="editor-zone" aria-label="小説入力">
        <div className="counter-row">
          <div className="counter-label">文字数制限</div>
          <div
            className={`counter-value ${isOverLimit ? "over" : ""}`}
            aria-live="polite"
          >
            <span className="counter-current">{charCount}</span>
            <span className="counter-max">／{MAX_NOVEL_CHARS}字</span>
          </div>
        </div>

        {isOverLimit && (
          <div className="limit-warning" role="alert">
            {MAX_NOVEL_CHARS}字を{charCount - MAX_NOVEL_CHARS}
            字超えています。{MAX_NOVEL_CHARS}字以内に収めてください。
          </div>
        )}

        <textarea
          ref={textareaRef}
          className={`novel-input ${isOverLimit ? "over" : ""}`}
          placeholder="ここにショートショート小説を書く（400字以内・お題の3語をすべて使ってください）"
          disabled={isEditorLocked}
          value={novelText}
          onChange={(e) => {
            setNovelText(e.target.value);
            if (validationMessage) {
              setValidationMessage(null);
              setMissingWords([]);
            }
          }}
          rows={9}
        />

        {validationMessage && phase === "writing" && (
          <div className="validation-box" role="alert">
            <div className="validation-title">{validationMessage}</div>
            <div className="validation-hint">
              {validationMessage === "未完成"
                ? "本文を書いてから、もう一度「できた」を押してください。"
                : "足りない言葉を本文に織り込んで、もう一度「できた」を押してください。"}
            </div>
          </div>
        )}

        <button
          type="button"
          className="main-btn"
          onClick={handleSubmit}
          disabled={!daily || isOverLimit || isEditorLocked}
        >
          {phase === "evaluating" ? "評価中..." : "できた"}
        </button>
      </section>

      {phase === "evaluating" && daily && (
        <section className="result-section" aria-live="polite">
          <div className="story-zone">
            <div className="story-block">
              <div className="story-cap">
                あなたの物語（お題：{daily.words.join("・")}）
              </div>
              <div className="story-text">{finalNovel}</div>
            </div>
          </div>
          <div className="eval-box">
            <div className="eval-loading">選者が物語を読み込んでいます……</div>
          </div>
        </section>
      )}

      {phase === "error" && daily && (
        <section className="result-section">
          <div className="story-zone">
            <div className="story-block">
              <div className="story-cap">
                あなたの物語（お題：{daily.words.join("・")}）
              </div>
              <div className="story-text">{finalNovel}</div>
            </div>
          </div>
          <div className="eval-box eval-box-error" role="alert">
            <div className="error-text">評価できませんでした</div>
            <p className="error-sub">
              通信状況やAI側の混雑により評価を完了できませんでした。そのまま再試行できます。
            </p>
            {evalErrorDetail && (
              <div className="error-detail">詳細：{evalErrorDetail}</div>
            )}
            <button
              type="button"
              className="retry-btn"
              onClick={handleRetryEvaluation}
            >
              再試行
            </button>
            <button
              type="button"
              className="sub-btn"
              onClick={handleBackToEdit}
            >
              本文を書き直す
            </button>
          </div>
        </section>
      )}

      {phase === "result" && result && daily && (
        <section className="result-section" aria-label="AI評価結果">
          <div className="story-zone">
            <div className="story-block">
              <div className="story-cap">
                あなたの物語（お題：{daily.words.join("・")} ／{" "}
                {countCharacters(finalNovel)}字）
              </div>
              <div className="story-text">{finalNovel}</div>
            </div>
          </div>

          <div className="eval-box">
            <div className="eval-score">
              {totalScore} <small>/ 100点 ／ AI評価</small>
            </div>
            <div className="eval-row">
              <span>必須3語の使い方</span>
              <b>
                {result.mustUseScore} <small>/ 25</small>
              </b>
            </div>
            <div className="eval-row">
              <span>物語の起伏・展開</span>
              <b>
                {result.storyScore} <small>/ 25</small>
              </b>
            </div>
            <div className="eval-row">
              <span>意外性</span>
              <b>
                {result.surpriseScore} <small>/ 25</small>
              </b>
            </div>
            <div className="eval-row">
              <span>映像と余韻</span>
              <b>
                {result.imageScore} <small>/ 25</small>
              </b>
            </div>
            <div className="eval-comment">{result.comment}</div>
          </div>

          <div className="post-placeholder">
            <div className="post-placeholder-label">作品の扱い</div>
            <div className="post-actions">
              <button
                type="button"
                className="post-btn primary"
                onClick={() => handlePlaceholderAction("投稿機能")}
              >
                投稿する
              </button>
              <button
                type="button"
                className="post-btn secondary"
                onClick={() => handlePlaceholderAction("投稿せずに終わる機能")}
              >
                投稿しない
              </button>
            </div>
            {postNotice && (
              <div className="prep-notice" role="status">
                {postNotice}
              </div>
            )}
          </div>

          <button
            type="button"
            className="sub-btn"
            onClick={handleWriteAgain}
          >
            もう一度書く
          </button>
        </section>
      )}

      <footer className="note">
        第1段階プロトタイプ：お題（3語）は毎日0時（日本時間）に全員共通で切り替わります。投稿・投票機能は第2段階で追加予定です。
      </footer>
    </div>
  );
}
