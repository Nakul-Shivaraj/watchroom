// Talks to a real Postgres (DATABASE_URL), already migrated. Skipped if DATABASE_URL isn't set.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { checkLogin, createSession, deleteSession, getUserByToken, hashToken } from "@/lib/auth.ts";
import { hashPassword } from "@/lib/password.ts";
import { getUsage } from "@/lib/quota.ts";

const url = process.env.DATABASE_URL;

describe.skipIf(!url)("logins, sessions and usage (database)", () => {
  const db = new Pool({ connectionString: url });
  const email = `Test-${randomUUID()}@example.com`;
  let userId = "";

  beforeAll(async () => {
    const { rows } = await db.query(
      `INSERT INTO users (email, password_hash, is_demo, quota_bytes, daily_upload_limit)
       VALUES ($1, $2, true, 1000, 3) RETURNING id`,
      [email, await hashPassword("pw-for-tests")]
    );
    userId = rows[0].id;
  });

  afterAll(async () => {
    await db.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await db.end();
  });

  it("logs in with the right password, email case doesn't matter", async () => {
    const user = await checkLogin(db, email.toUpperCase(), "pw-for-tests");
    expect(user?.id).toBe(userId);
    expect(user?.isDemo).toBe(true);
  });

  it("refuses a wrong password or unknown email", async () => {
    expect(await checkLogin(db, email, "nope")).toBeNull();
    expect(await checkLogin(db, "nobody@example.com", "pw-for-tests")).toBeNull();
  });

  it("creates a session, finds the user by it, and logs out", async () => {
    const { token } = await createSession(db, userId);
    expect((await getUserByToken(db, token))?.id).toBe(userId);

    // Only the hash is stored, never the token itself
    const stored = await db.query(`SELECT token_hash FROM sessions WHERE user_id = $1`, [userId]);
    expect(stored.rows[0].token_hash).toBe(hashToken(token));
    expect(stored.rows[0].token_hash).not.toBe(token);

    await deleteSession(db, token);
    expect(await getUserByToken(db, token)).toBeNull();
  });

  it("ignores expired sessions and made-up tokens", async () => {
    const { token } = await createSession(db, userId);
    await db.query(`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = $1`, [hashToken(token)]);
    expect(await getUserByToken(db, token)).toBeNull();
    expect(await getUserByToken(db, "made-up")).toBeNull();
    expect(await getUserByToken(db, undefined)).toBeNull();
  });

  it("counts space used and uploads in the last 24 hours", async () => {
    await db.query(
      `INSERT INTO videos (id, owner_id, title, license_note, size_bytes, created_at) VALUES
       ($1, $3, 'new', 'mine', 300, now()),
       ($2, $3, 'old', 'mine', 200, now() - interval '2 days')`,
      [`t-${randomUUID()}`, `t-${randomUUID()}`, userId]
    );
    expect(await getUsage(db, userId)).toEqual({ usedBytes: 500, uploadsToday: 1 });
  });

  it("a rejected upload (files deleted) frees its space but still counts as today's upload", async () => {
    await db.query(
      `INSERT INTO videos (id, owner_id, title, license_note, size_bytes, status, source_key)
       VALUES ($1, $2, 'rejected', 'mine', 400, 'failed', NULL)`,
      [`t-${randomUUID()}`, userId]
    );
    expect(await getUsage(db, userId)).toEqual({ usedBytes: 500, uploadsToday: 2 });
  });

  it("the database itself refuses files over 200 MB", async () => {
    await expect(
      db.query(
        `INSERT INTO videos (id, owner_id, title, license_note, size_bytes) VALUES ($1, $2, 'big', 'mine', $3)`,
        [`t-${randomUUID()}`, userId, 200 * 1024 * 1024 + 1]
      )
    ).rejects.toThrow(/check constraint/);
  });
});
