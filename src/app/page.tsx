"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { getOrCreateDeviceId } from "@/lib/device";
import {
  MAX_NOVEL_CHARS,
  countCharacters,
  getDailyThemes,
} from "@/lib/novelThemes";
import type {
  ApiErrorResponse,
  CreateVoteResponse,
  CreateWorkResponse,
  DailyThemes,
  EvaluateErrorResponse,
  EvaluationResult,
  GamePhase,
  WorkItem,
  WorksListResponse,
} from "@/types/novel";

const EVAL_CLIENT_TIMEOUT_MS = 55_000;
const MAX_AUTHOR_NAME_CHARS = 20;

const emptySubscribe = () => () => {};
let cachedDailyThemes: DailyThemes | null = null;
let cachedDeviceId: string | null = null;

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

function getClientDeviceIdSnapshot(): string {
  if (cachedDeviceId === null) {
    cachedDeviceId = getOrCreateDeviceId();
  }
  return cachedDeviceId;
}

function getServerDeviceIdSnapshot(): string {
  return "";
}

async function loadTodayWorks(
  activeDeviceId: string
): Promise<WorksListResponse> {
  const query = activeDeviceId
    ? `?deviceId=${encodeURIComponent(activeDeviceId)}`
    : "";
  const res = await fetch(`/api/works${query}`, {
    method: "GET",
    cache: "no-store",
  });

  const payload = (await res.json().catch(() => ({}))) as Partial<
    WorksListResponse & ApiErrorResponse
  >;

  if (!res.ok) {
    throw new Error(payload.error || `HTTP ${res.status}`);
  }

  const configured = payload.dbConfigured !== false;
  return {
    dbConfigured: configured,
    dateKey: typeof payload.dateKey === "string" ? payload.dateKey : "",
    works: configured && Array.isArray(payload.works) ? payload.works : [],
  };
}

export default function HomePage() {
  const daily = useSyncExternalStore(
    emptySubscribe,
    getClientDailySnapshot,
    getServerDailySnapshot
  );
  const deviceId = useSyncExternalStore(
    emptySubscribe,
    getClientDeviceIdSnapshot,
    getServerDeviceIdSnapshot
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

  // 第2段階：投稿・掲示・投票ステート
  const [authorName, setAuthorName] = useState<string>("");
  const [postStatus, setPostStatus] = useState<
    "idle" | "posting" | "posted" | "skipped" | "error"
  >("idle");
  const [postErrorMsg, setPostErrorMsg] = useState<string | null>(null);
  const [postedWorkId, setPostedWorkId] = useState<string | null>(null);

  const [dbConfigured, setDbConfigured] = useState<boolean | null>(null);
  const [works, setWorks] = useState<WorkItem[]>([]);
  const [isLoadingWorks, setIsLoadingWorks] = useState<boolean>(true);
  const [worksError, setWorksError] = useState<string | null>(null);
  const [votingIds, setVotingIds] = useState<Record<string, boolean>>({});

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const boardRef = useRef<HTMLElement | null>(null);

  const refreshTodayWorks = useCallback(async (activeDeviceId: string) => {
    try {
      const data = await loadTodayWorks(activeDeviceId);
      setDbConfigured(data.dbConfigured);
      setWorks(data.works);
      setWorksError(null);
    } catch (err) {
      console.error("Failed to fetch works:", err);
      setWorksError("今日の投稿を読み込めませんでした。");
    } finally {
      setIsLoadingWorks(false);
    }
  }, []);

  useEffect(() => {
    if (!deviceId) return;
    let cancelled = false;

    loadTodayWorks(deviceId)
      .then((data) => {
        if (cancelled) return;
        setDbConfigured(data.dbConfigured);
        setWorks(data.works);
        setWorksError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Failed to fetch works:", err);
        setWorksError("今日の投稿を読み込めませんでした。");
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingWorks(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [deviceId]);

  const charCount = useMemo(() => countCharacters(novelText), [novelText]);
  const isOverLimit = charCount > MAX_NOVEL_CHARS;
  const authorCharCount = useMemo(
    () => countCharacters(authorName),
    [authorName]
  );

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
    async (
      textToEvaluate: string,
      themesToEvaluate: [string, string, string]
    ) => {
      setPhase("evaluating");
      setValidationMessage(null);
      setMissingWords([]);
      setEvalErrorDetail(null);
      setPostStatus("idle");
      setPostErrorMsg(null);
      setPostedWorkId(null);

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
    setPostStatus("idle");
    setPostErrorMsg(null);
    setPostedWorkId(null);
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
    setPostStatus("idle");
    setPostErrorMsg(null);
    setPostedWorkId(null);
    setPhase("writing");
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 20);
  };

  const handlePostWork = async () => {
    if (
      !result ||
      !finalNovel ||
      postStatus === "posting" ||
      postStatus === "posted"
    ) {
      return;
    }

    const activeDeviceId = deviceId || getOrCreateDeviceId();
    if (!activeDeviceId) {
      setPostStatus("error");
      setPostErrorMsg("端末IDを取得できませんでした。");
      return;
    }

    setPostStatus("posting");
    setPostErrorMsg(null);

    try {
      const res = await fetch("/api/works", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body: finalNovel,
          authorName,
          deviceId: activeDeviceId,
          mustUseScore: result.mustUseScore,
          storyScore: result.storyScore,
          surpriseScore: result.surpriseScore,
          imageScore: result.imageScore,
          comment: result.comment,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as Partial<
        CreateWorkResponse & ApiErrorResponse
      >;

      if (res.status === 503 && payload.code === "DB_NOT_CONFIGURED") {
        setDbConfigured(false);
        setPostStatus("idle");
        return;
      }

      if (!res.ok) {
        setPostStatus("error");
        setPostErrorMsg(
          typeof payload.error === "string"
            ? payload.error
            : "投稿に失敗しました。もう一度お試しください。"
        );
        return;
      }

      setPostedWorkId(typeof payload.id === "string" ? payload.id : null);
      setPostStatus("posted");
      await refreshTodayWorks(activeDeviceId);
    } catch (err) {
      console.error("Failed to post work:", err);
      setPostStatus("error");
      setPostErrorMsg("通信エラーにより投稿できませんでした。");
    }
  };

  const handleSkipPost = () => {
    setPostStatus("skipped");
    setPostErrorMsg(null);
  };

  const handleScrollToBoard = () => {
    boardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleVote = async (target: WorkItem) => {
    const activeDeviceId = deviceId || getOrCreateDeviceId();
    if (
      !activeDeviceId ||
      target.isOwn ||
      target.hasVoted ||
      votingIds[target.id]
    ) {
      return;
    }

    const previousCount = target.voteCount;
    setVotingIds((prev) => ({ ...prev, [target.id]: true }));

    // 楽観的更新：即時に +1・投票済みにする
    setWorks((prev) =>
      prev.map((item) =>
        item.id === target.id
          ? { ...item, voteCount: item.voteCount + 1, hasVoted: true }
          : item
      )
    );

    try {
      const res = await fetch("/api/votes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workId: target.id,
          deviceId: activeDeviceId,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as Partial<
        CreateVoteResponse & ApiErrorResponse
      >;

      if (res.status === 409) {
        // 重複投票はエラーにせず「投票済み」として確定する
        setWorks((prev) =>
          prev.map((item) =>
            item.id === target.id
              ? {
                  ...item,
                  hasVoted: true,
                  voteCount:
                    typeof payload.voteCount === "number"
                      ? payload.voteCount
                      : previousCount,
                }
              : item
          )
        );
        return;
      }

      if (res.status === 503 && payload.code === "DB_NOT_CONFIGURED") {
        setDbConfigured(false);
        setWorks((prev) =>
          prev.map((item) =>
            item.id === target.id
              ? { ...item, voteCount: previousCount, hasVoted: false }
              : item
          )
        );
        return;
      }

      if (!res.ok) {
        throw new Error(payload.error || `HTTP ${res.status}`);
      }

      setWorks((prev) =>
        prev.map((item) =>
          item.id === target.id
            ? {
                ...item,
                hasVoted: true,
                voteCount:
                  typeof payload.voteCount === "number"
                    ? payload.voteCount
                    : item.voteCount,
              }
            : item
        )
      );
    } catch (err) {
      console.error("Failed to vote:", err);
      setWorks((prev) =>
        prev.map((item) =>
          item.id === target.id
            ? { ...item, voteCount: previousCount, hasVoted: false }
            : item
        )
      );
    } finally {
      setVotingIds((prev) => ({ ...prev, [target.id]: false }));
    }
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

          <div className="post-panel">
            <div className="post-panel-label">この作品を今日の掲示に投稿する？</div>

            {dbConfigured === false ? (
              <div className="prep-notice" role="status">
                準備中（投稿機能は現在準備中です）
              </div>
            ) : (
              <>
                <div className="author-field">
                  <label htmlFor="author-name-input" className="author-label">
                    <span>ペンネーム（任意）</span>
                    <small>
                      未入力なら「名無し」・{authorCharCount}／
                      {MAX_AUTHOR_NAME_CHARS}字
                    </small>
                  </label>
                  <input
                    id="author-name-input"
                    type="text"
                    className="author-input"
                    placeholder="例：星新一（空欄可・20字以内）"
                    maxLength={MAX_AUTHOR_NAME_CHARS}
                    value={authorName}
                    onChange={(e) => setAuthorName(e.target.value)}
                    disabled={
                      postStatus === "posting" ||
                      postStatus === "posted" ||
                      postStatus === "skipped"
                    }
                  />
                </div>

                {postErrorMsg && (
                  <div className="post-error" role="alert">
                    {postErrorMsg}
                  </div>
                )}

                {postStatus === "posted" ? (
                  <div className="post-done-box" role="status">
                    <div className="post-done-title">
                      投稿しました！「今日の投稿」に掲載されました。
                    </div>
                    <button
                      type="button"
                      className="jump-board-btn"
                      onClick={handleScrollToBoard}
                    >
                      今日の投稿を見る ↓
                    </button>
                  </div>
                ) : postStatus === "skipped" ? (
                  <div className="post-skipped-box" role="status">
                    投稿しませんでした（作品は保存されていません）。
                  </div>
                ) : (
                  <div className="post-actions">
                    <button
                      type="button"
                      className="post-btn primary"
                      disabled={postStatus === "posting"}
                      onClick={handlePostWork}
                    >
                      {postStatus === "posting" ? "投稿中..." : "投稿する"}
                    </button>
                    <button
                      type="button"
                      className="post-btn secondary"
                      disabled={postStatus === "posting"}
                      onClick={handleSkipPost}
                    >
                      投稿しない
                    </button>
                  </div>
                )}
              </>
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

      <section
        id="today-works"
        ref={boardRef}
        className="board-section"
        aria-label="今日の投稿"
      >
        <div className="board-header">
          <h2 className="board-title">
            <span>今日の投稿</span>
          </h2>
          {dbConfigured !== false && !isLoadingWorks && (
            <div className="board-count">{works.length}作品</div>
          )}
        </div>

        {dbConfigured === false ? (
          <div className="board-prep-box" role="status">
            準備中（投稿・掲示・投票機能は現在準備中です）
          </div>
        ) : isLoadingWorks ? (
          <div className="board-empty">今日の投稿を読み込んでいます……</div>
        ) : worksError ? (
          <div className="board-empty" role="alert">
            {worksError}
          </div>
        ) : works.length === 0 ? (
          <div className="board-empty">
            まだ今日の投稿はありません。最初の1作を書いて投稿してみませんか？
          </div>
        ) : (
          <div className="works-list">
            {works.map((work, index) => {
              const isVoting = Boolean(votingIds[work.id]);
              const isJustPosted = postedWorkId === work.id;
              return (
                <article
                  key={work.id}
                  className={`work-card ${
                    index % 2 === 0 ? "tilt-a" : "tilt-b"
                  } ${isJustPosted ? "just-posted" : ""}`}
                >
                  <div className="work-top-bar">
                    <div className="work-author-wrap">
                      <span className="work-author-label">作者</span>
                      <span className="work-author-name">
                        {work.authorName}
                      </span>
                      {work.isOwn && (
                        <span className="work-own-tag">あなたの作品</span>
                      )}
                    </div>
                    <div className="work-total-stamp">
                      <span>{work.totalScore}</span>
                      <small>点</small>
                    </div>
                  </div>

                  <div className="work-themes-bar" aria-label="お題3語">
                    {work.themes.map((word, idx) => (
                      <span key={`${work.id}-${idx}`} className="work-theme-chip">
                        <small>0{idx + 1}</small>
                        {word}
                      </span>
                    ))}
                  </div>

                  <div className="work-body">{work.body}</div>

                  <div className="work-scores-grid" aria-label="AI評価内訳">
                    <div className="work-score-cell">
                      <span>必須3語</span>
                      <b>
                        {work.mustUseScore}
                        <small>/25</small>
                      </b>
                    </div>
                    <div className="work-score-cell">
                      <span>起伏・展開</span>
                      <b>
                        {work.storyScore}
                        <small>/25</small>
                      </b>
                    </div>
                    <div className="work-score-cell">
                      <span>意外性</span>
                      <b>
                        {work.surpriseScore}
                        <small>/25</small>
                      </b>
                    </div>
                    <div className="work-score-cell">
                      <span>映像と余韻</span>
                      <b>
                        {work.imageScore}
                        <small>/25</small>
                      </b>
                    </div>
                  </div>

                  <div className="work-comment">
                    <span className="work-comment-tag">AI選者講評</span>
                    <p>{work.comment}</p>
                  </div>

                  <div className="work-vote-bar">
                    <div className="work-vote-count">
                      <span className="work-vote-num">{work.voteCount}</span>
                      <span className="work-vote-unit">票</span>
                    </div>

                    <button
                      type="button"
                      className={`work-vote-btn ${
                        work.isOwn
                          ? "own"
                          : work.hasVoted
                          ? "voted"
                          : "voteable"
                      }`}
                      disabled={work.isOwn || work.hasVoted || isVoting}
                      onClick={() => handleVote(work)}
                    >
                      {work.isOwn
                        ? "自分の作品"
                        : work.hasVoted
                        ? "投票済み"
                        : isVoting
                        ? "投票中..."
                        : "この作品に投票"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <footer className="note">
        お題（3語）と「今日の投稿」は毎日0時（日本時間）に切り替わります。
      </footer>
    </div>
  );
}
