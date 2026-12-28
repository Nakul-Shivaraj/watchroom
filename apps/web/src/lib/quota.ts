// Can this user upload this file? Pure rules here (easy to test);
// the database lookup is in getUsage().
import type { Pool } from "pg";
import { MAX_DURATION_SEC, MAX_UPLOAD_BYTES } from "./limits.ts";

export type Usage = { usedBytes: number; uploadsToday: number };
export type Limits = { quotaBytes: number; dailyUploadLimit: number };
export type UploadCheck = { ok: true } | { ok: false; reason: string };

const MB = 1024 * 1024;
export const formatMB = (bytes: number) => `${Math.round(bytes / MB)} MB`;

export function checkUpload(
  file: { sizeBytes: number; durationSec?: number },
  usage: Usage,
  limits: Limits
): UploadCheck {
  if (!(file.sizeBytes > 0)) return { ok: false, reason: "The file is empty." };
  if (file.sizeBytes > MAX_UPLOAD_BYTES)
    return { ok: false, reason: `Files can be at most ${formatMB(MAX_UPLOAD_BYTES)}.` };
  if (file.durationSec !== undefined && file.durationSec > MAX_DURATION_SEC)
    return { ok: false, reason: "Videos can be at most 10 minutes long." };
  if (usage.uploadsToday >= limits.dailyUploadLimit)
    return { ok: false, reason: `You can upload ${limits.dailyUploadLimit} videos a day. Try again tomorrow.` };
  if (usage.usedBytes + file.sizeBytes > limits.quotaBytes) {
    const left = Math.max(0, limits.quotaBytes - usage.usedBytes);
    return { ok: false, reason: `Not enough space: ${formatMB(left)} left of ${formatMB(limits.quotaBytes)}.` };
  }
  return { ok: true };
}

// Space counts every video the user has (originals of failed uploads still take space)
export async function getUsage(db: Pool, userId: string): Promise<Usage> {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(size_bytes), 0)::bigint AS used,
            COUNT(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS today
     FROM videos WHERE owner_id = $1`,
    [userId]
  );
  return { usedBytes: Number(rows[0].used), uploadsToday: rows[0].today };
}
