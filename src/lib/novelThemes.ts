import type { DailyThemes } from "@/types/novel";

export const MAX_NOVEL_CHARS = 400;

export const THEME_WORDS: readonly string[] = [
  "スマホ",
  "電池",
  "傘",
  "猫",
  "駅",
  "月",
  "味噌汁",
  "鍵",
  "鏡",
  "雪",
  "自転車",
  "手紙",
  "金魚",
  "時計",
  "窓",
  "鳥",
  "川",
  "森",
  "島",
  "船",
  "灯台",
  "砂漠",
  "氷",
  "炎",
  "風船",
  "眼鏡",
  "切符",
  "橋",
  "城",
  "庭",
  "種",
  "湯気",
  "泡",
  "影",
  "光",
  "音",
  "歌",
  "夢",
  "秘密",
  "地図",
  "写真",
  "映画",
  "詩",
  "辞書",
  "鉛筆",
  "鞄",
  "帽子",
  "手袋",
  "財布",
  "虹",
  "雷",
  "霧",
  "波",
  "貝殻",
  "真珠",
  "糸",
  "布",
  "紙",
  "木",
  "石",
  "空",
  "海",
  "山",
  "泉",
  "滝",
  "湖",
  "布団",
  "小銭",
  "プリン",
  "教室",
  "カラス",
  "会議",
  "改札",
  "段ボール",
  "ラーメン",
  "コンビニ",
  "カレンダー",
  "小包",
  "自販機",
  "終電",
  "朝",
  "ホーム",
  "画面",
  "沈黙",
  "期限",
  "風",
  "山道",
  "小路",
  "横丁",
  "市場",
  "港",
  "岬",
  "洞窟",
  "沼",
  "池",
  "谷",
] as const;

/**
 * Asia/Tokyo 基準の YYYY-MM-DD と表示用日付、および今日の必須3語を返す。
 * JST経過日数 * 3 を起点に96語プールから連続3語を取得（96 / 3 = 32日で全語一巡・重複なし）。
 */
export function getDailyThemes(now: Date = new Date()): DailyThemes {
  const dateFormatter = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const parts = dateFormatter.formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";

  const weekdayFormatter = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    weekday: "short",
  });
  const weekday = weekdayFormatter.format(now);

  const dateKey = `${year}-${month}-${day}`;
  const dateLabel = `${year} / ${month} / ${day}（${weekday}）`;

  // JST の YYYY-MM-DD を UTC 00:00:00 として日数化し、サーバー・クライアントのTZ差を完全に排除する
  const jstDayNumber = Math.floor(
    Date.UTC(Number(year), Number(month) - 1, Number(day)) / 86_400_000
  );

  const poolSize = THEME_WORDS.length; // 96
  const startIndex = (((jstDayNumber * 3) % poolSize) + poolSize) % poolSize;

  const words: [string, string, string] = [
    THEME_WORDS[startIndex % poolSize],
    THEME_WORDS[(startIndex + 1) % poolSize],
    THEME_WORDS[(startIndex + 2) % poolSize],
  ];

  return {
    dateKey,
    dateLabel,
    words,
  };
}

/**
 * サロゲートペアを考慮した文字数を返す
 */
export function countCharacters(text: string): number {
  return Array.from(text).length;
}

/**
 * 本文に含まれていない必須お題ワードの一覧を返す
 */
export function findMissingThemes(
  novel: string,
  themes: readonly string[]
): string[] {
  return themes.filter((word) => word.length > 0 && !novel.includes(word));
}

/**
 * 不足語エラーメッセージを整形する（例: 『猫』が使われていません / 『猫』『駅』が使われていません）
 */
export function formatMissingWordsMessage(missingWords: readonly string[]): string {
  const quoted = missingWords.map((word) => `『${word}』`).join("");
  return `${quoted}が使われていません`;
}
