// Creates the demo logins (and an admin if ADMIN_EMAIL/ADMIN_PASSWORD are set).
// Safe to run again: it resets their passwords and limits. Run: npm run db:seed
import pg from "pg";
import { randomBytes } from "node:crypto";
import { hashPassword } from "../src/lib/password.ts";
import {
  ADMIN_DAILY_UPLOADS, ADMIN_QUOTA_BYTES, DEMO_DAILY_UPLOADS, DEMO_QUOTA_BYTES,
} from "../src/lib/limits.ts";

// These are public on purpose (listed in the README)
const DEMO_USERS = ["demo1@watchroom.dev", "demo2@watchroom.dev"];
const DEMO_PASSWORD = "watchroom-demo";
const LIBRARY_EMAIL = "library@watchroom.dev";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

async function upsertUser(email: string, password: string, role: string, isDemo: boolean, quota: number, daily: number) {
  await client.query(
    `INSERT INTO users (email, password_hash, role, is_demo, quota_bytes, daily_upload_limit)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (lower(email)) DO UPDATE SET password_hash = $2, role = $3, is_demo = $4,
       quota_bytes = $5, daily_upload_limit = $6`,
    [email, await hashPassword(password), role, isDemo, quota, daily]
  );
  console.log(`ready: ${email} (${role}${isDemo ? ", demo" : ""})`);
}

try {
  for (const email of DEMO_USERS) {
    await upsertUser(email, DEMO_PASSWORD, "user", true, DEMO_QUOTA_BYTES, DEMO_DAILY_UPLOADS);
  }
  // Owns the seeded demo videos. Nobody logs in as it (random password), and it isn't a
  // demo user, so the daily reset never touches its videos.
  await upsertUser(LIBRARY_EMAIL, randomBytes(24).toString("base64url"), "user", false, ADMIN_QUOTA_BYTES, ADMIN_DAILY_UPLOADS);

  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    if (ADMIN_PASSWORD.length < 12) throw new Error("ADMIN_PASSWORD must be at least 12 characters");
    await upsertUser(ADMIN_EMAIL, ADMIN_PASSWORD, "admin", false, ADMIN_QUOTA_BYTES, ADMIN_DAILY_UPLOADS);
  } else {
    console.log("no admin created (set ADMIN_EMAIL and ADMIN_PASSWORD to add one)");
  }
} finally {
  await client.end();
}
