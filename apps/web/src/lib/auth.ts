// Logins and sessions, without anything Next.js-specific (so it can be tested directly).
// The browser gets a random token in a cookie; the database only stores its SHA-256 hash.
import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { verifyPassword } from "./password.ts";

export const SESSION_DAYS = 7;

export type User = {
  id: string;
  email: string;
  role: "user" | "admin";
  isDemo: boolean;
  quotaBytes: number;
  dailyUploadLimit: number;
};

const USER_COLUMNS = `u.id, u.email, u.role, u.is_demo, u.quota_bytes, u.daily_upload_limit`;

function toUser(row: Record<string, unknown>): User {
  return {
    id: row.id as string,
    email: row.email as string,
    role: row.role as User["role"],
    isDemo: row.is_demo as boolean,
    quotaBytes: Number(row.quota_bytes),
    dailyUploadLimit: row.daily_upload_limit as number,
  };
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// Returns the user if the email and password match, otherwise null
export async function checkLogin(db: Pool, email: string, password: string): Promise<User | null> {
  const { rows } = await db.query(
    `SELECT ${USER_COLUMNS}, u.password_hash FROM users u WHERE lower(u.email) = lower($1)`,
    [email.trim()]
  );
  if (!rows[0]) return null;
  return (await verifyPassword(password, rows[0].password_hash)) ? toUser(rows[0]) : null;
}

export async function createSession(db: Pool, userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`, [
    hashToken(token), userId, expiresAt,
  ]);
  return { token, expiresAt };
}

export async function getUserByToken(db: Pool, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const { rows } = await db.query(
    `SELECT ${USER_COLUMNS} FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)]
  );
  return rows[0] ? toUser(rows[0]) : null;
}

export async function deleteSession(db: Pool, token: string | undefined): Promise<void> {
  if (token) await db.query(`DELETE FROM sessions WHERE token_hash = $1`, [hashToken(token)]);
}
