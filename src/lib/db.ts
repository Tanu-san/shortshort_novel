import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

export type DbClient = NeonQueryFunction<false, false>;

function readDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * サーバー側に DATABASE_URL が設定されているかを返す
 */
export function isDatabaseConfigured(): boolean {
  return readDatabaseUrl().length > 0;
}

/**
 * Neon Postgres のサーバー側クライアントを返す。
 * DATABASE_URL 未設定時は例外を出さず null を返す。
 */
export function getDb(): DbClient | null {
  const url = readDatabaseUrl();
  if (!url) return null;
  return neon(url);
}
