// The upload flow, step by step:
//   createUpload  -> checks quota, starts an R2 multipart upload, saves the video as "uploading"
//   finishUpload  -> joins the parts, checks the size, runs ffprobe, queues the transcode
//   syncStatus    -> asks PulseQueue how the transcode is going and saves the answer
import type { Pool } from "pg";
import type { User } from "./auth.ts";
import { checkUpload, getUsage } from "./quota.ts";
import { planParts, newVideoId, sourceKeyFor, mediaPrefixFor, type NewUpload } from "./uploads.ts";
import * as r2 from "./r2.ts";
import { probe } from "./probe.ts";
import { getJob, idempotencyKeyFor, submitTranscode, videoStatusFor } from "./pulsequeue.ts";

export type VideoStatus = "uploading" | "uploaded" | "queued" | "transcoding" | "ready" | "failed";
export type StatusReply = { status: VideoStatus; error: string | null };
type Fail = { ok: false; httpStatus: number; reason: string };

export async function createUpload(db: Pool, user: User, input: NewUpload)
  : Promise<{ ok: true; videoId: string; partSize: number; partCount: number } | Fail> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Lock this user's row so two uploads started at once can't both squeeze past the quota
    await client.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [user.id]);
    const usage = await getUsage(client, user.id);
    const check = checkUpload(input, usage, user);
    if (!check.ok) {
      await client.query("ROLLBACK");
      return { ok: false, httpStatus: 400, reason: check.reason };
    }

    const videoId = newVideoId();
    const key = sourceKeyFor(videoId);
    const uploadId = await r2.startUpload(key, input.contentType);
    await client.query(
      `INSERT INTO videos (id, owner_id, title, license_note, size_bytes, duration_sec, source_key, upload_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [videoId, user.id, input.title, input.licenseNote, input.sizeBytes, input.durationSec ?? null, key, uploadId]
    );
    await client.query("COMMIT");
    return { ok: true, videoId, ...planParts(input.sizeBytes) };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function getOwnedVideo(db: Pool, user: User, videoId: string) {
  const { rows } = await db.query(
    `SELECT * FROM videos WHERE id = $1 AND (owner_id = $2 OR $3)`,
    [videoId, user.id, user.role === "admin"]
  );
  return rows[0] ?? null;
}

// Throw away a bad upload: delete what's in R2 and tell the uploader why
async function reject(db: Pool, video: any, reason: string): Promise<StatusReply> {
  if (video.upload_id) await r2.abortUpload(video.source_key, video.upload_id).catch(() => {});
  await r2.deleteSource(video.source_key).catch(() => {});
  await db.query(
    `UPDATE videos SET status = 'failed', error = $2, source_key = NULL, upload_id = NULL, updated_at = now()
     WHERE id = $1`,
    [video.id, reason]
  );
  return { status: "failed", error: reason };
}

export async function finishUpload(db: Pool, video: any)
  : Promise<StatusReply & { missingParts?: number[] }> {
  // Only one request gets to finish an upload; a double-click just sees the current status
  const claimed = await db.query(
    `UPDATE videos SET status = 'uploaded', updated_at = now() WHERE id = $1 AND status = 'uploading' RETURNING *`,
    [video.id]
  );
  if (!claimed.rows[0]) {
    const now = await db.query(`SELECT status, error FROM videos WHERE id = $1`, [video.id]);
    return { status: now.rows[0].status, error: now.rows[0].error };
  }
  const v = claimed.rows[0];
  const declaredSize = Number(v.size_bytes);

  try {
    let size = await r2.sourceSize(v.source_key);
    if (size === null) {
      // Not joined yet: make sure every part arrived and nothing extra was sent
      const { partCount } = planParts(declaredSize);
      const parts = await r2.listUploadedParts(v.source_key, v.upload_id);
      const total = parts.reduce((sum, p) => sum + p.size, 0);
      if (total > declaredSize || parts.some((p) => p.partNumber > partCount))
        return reject(db, v, "The file is bigger than when the upload started.");
      if (parts.length < partCount || total < declaredSize) {
        await db.query(`UPDATE videos SET status = 'uploading' WHERE id = $1`, [v.id]);
        const have = new Set(parts.map((p) => p.partNumber));
        const missingParts = Array.from({ length: partCount }, (_, i) => i + 1).filter((n) => !have.has(n));
        return { status: "uploading", error: "Some parts are still missing.", missingParts };
      }
      await r2.completeUpload(v.source_key, v.upload_id, parts);
      size = await r2.sourceSize(v.source_key);
    }
    if (size !== declaredSize) return reject(db, v, "The uploaded file doesn't match its size.");

    const check = await probe(await r2.signSourceReadUrl(v.source_key));
    if (!check.ok) return reject(db, v, check.reason);

    await db.query(
      `UPDATE videos SET duration_sec = $2, width = $3, height = $4, upload_id = NULL, updated_at = now() WHERE id = $1`,
      [v.id, check.info.durationSec, check.info.width, check.info.height]
    );
  } catch (err) {
    // Something unexpected (like a network blip): put it back so the browser can try again
    await db.query(`UPDATE videos SET status = 'uploading' WHERE id = $1 AND status = 'uploaded'`, [v.id]);
    throw err;
  }
  return queueTranscode(db, v.id, v.source_key);
}

// Send the job to PulseQueue. If PulseQueue is down, the video waits as "uploaded"
// and the next status check tries again (the idempotency key makes retries safe).
export async function queueTranscode(db: Pool, videoId: string, sourceKey: string): Promise<StatusReply> {
  try {
    const job = await submitTranscode(videoId, sourceKey);
    const status = videoStatusFor(job.status);
    await db.query(
      `INSERT INTO jobs (video_id, pulsequeue_job_id, idempotency_key, status, attempts)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (video_id) DO UPDATE SET status = $4, attempts = $5`,
      [videoId, String(job.id), idempotencyKeyFor(videoId), job.status, job.attempts ?? 0]
    );
    await db.query(
      `UPDATE videos SET status = $2, error = NULL, updated_at = now() WHERE id = $1 AND status = 'uploaded'`,
      [videoId, status === "ready" || status === "failed" ? "queued" : status]
    );
    return { status: "queued", error: null };
  } catch {
    const error = "Waiting for the transcoder to come online.";
    await db.query(`UPDATE videos SET error = $2, updated_at = now() WHERE id = $1`, [videoId, error]);
    return { status: "uploaded", error };
  }
}

export async function syncStatus(db: Pool, video: any): Promise<StatusReply> {
  if (video.status === "uploaded" && video.source_key) return queueTranscode(db, video.id, video.source_key);
  if (video.status !== "queued" && video.status !== "transcoding") return { status: video.status, error: video.error };

  const { rows } = await db.query(`SELECT * FROM jobs WHERE video_id = $1`, [video.id]);
  if (!rows[0]) return { status: video.status, error: video.error };

  let job;
  try {
    job = await getJob(rows[0].pulsequeue_job_id);
  } catch {
    return { status: video.status, error: video.error }; // PulseQueue unreachable: report what we know
  }
  const status = videoStatusFor(job.status);

  if (status === "ready") {
    await saveFinishedTranscode(db, video.id, job);
    return { status: "ready", error: null };
  }
  if (status === "failed") {
    const error = `Transcoding failed after ${job.attempts} tries: ${job.error ?? "unknown error"}`;
    await db.query(`UPDATE jobs SET status = $2, attempts = $3 WHERE video_id = $1`, [video.id, job.status, job.attempts]);
    await db.query(`UPDATE videos SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`, [video.id, error]);
    return { status: "failed", error };
  }
  await db.query(`UPDATE jobs SET status = $2, attempts = $3 WHERE video_id = $1`, [video.id, job.status, job.attempts]);
  await db.query(`UPDATE videos SET status = $2, updated_at = now() WHERE id = $1`, [video.id, status]);
  return { status, error: null };
}

async function saveFinishedTranscode(db: Pool, videoId: string, job: { status: string; attempts: number; result: any }) {
  const result = job.result || {};
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    for (const r of result.renditions || []) {
      await client.query(
        `INSERT INTO renditions (video_id, name, height, bandwidth, playlist_key) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (video_id, name) DO NOTHING`,
        [videoId, r.name, r.height, r.bandwidth, r.playlist]
      );
    }
    await client.query(
      `UPDATE jobs SET status = $2, attempts = $3, transcode_seconds = $4, finished_at = now() WHERE video_id = $1`,
      [videoId, job.status, job.attempts, result.transcodeSeconds ?? null]
    );
    // The worker deletes the original after a successful transcode
    await client.query(
      `UPDATE videos SET status = 'ready', error = NULL, source_key = NULL, updated_at = now() WHERE id = $1`,
      [videoId]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function listMyVideos(db: Pool, userId: string) {
  const { rows } = await db.query(
    `SELECT id, title, status, error, size_bytes, duration_sec, created_at FROM videos
     WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [userId]
  );
  return rows as { id: string; title: string; status: VideoStatus; error: string | null; size_bytes: string; duration_sec: string | null; created_at: Date }[];
}

// ---- watching, deleting ----

export type PublicVideo = {
  id: string; title: string; license_note: string; status: VideoStatus; error: string | null;
  owner_id: string; is_seeded: boolean; duration_sec: string | null; width: number | null; height: number | null;
  created_at: Date;
};

export async function getVideo(db: Pool, id: string): Promise<PublicVideo | null> {
  const { rows } = await db.query(
    `SELECT id, title, license_note, status, error, owner_id, is_seeded, duration_sec, width, height, created_at
     FROM videos WHERE id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

export async function getRenditions(db: Pool, id: string) {
  const { rows } = await db.query(
    `SELECT name, height, bandwidth FROM renditions WHERE video_id = $1 ORDER BY height`, [id]
  );
  return rows as { name: string; height: number; bandwidth: number }[];
}

// The demo videos everyone can see on the home page
export async function listSeededVideos(db: Pool) {
  const { rows } = await db.query(
    `SELECT id, title, license_note, duration_sec FROM videos
     WHERE is_seeded AND status = 'ready' ORDER BY created_at`
  );
  return rows as { id: string; title: string; license_note: string; duration_sec: string | null }[];
}

export const canDelete = (user: User | null, video: { owner_id: string }) =>
  !!user && (user.role === "admin" || user.id === video.owner_id);

// Delete a video's files from both buckets, then its row (renditions and job go with it).
// Not while a transcode is running: the worker would write files after we deleted them.
export async function deleteVideo(db: Pool, id: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { rows } = await db.query(`SELECT id, status, source_key, upload_id FROM videos WHERE id = $1`, [id]);
  const v = rows[0];
  if (!v) return { ok: true };
  if (v.status === "queued" || v.status === "transcoding" || v.status === "uploaded")
    return { ok: false, reason: "This video is still being processed. Delete it once it's ready or failed." };

  await removeVideoFiles(v);
  await db.query(`DELETE FROM videos WHERE id = $1`, [id]);
  return { ok: true };
}

export async function removeVideoFiles(v: { id: string; source_key: string | null; upload_id: string | null }) {
  const sourceKey = v.source_key || sourceKeyFor(v.id);
  if (v.upload_id) await r2.abortUpload(sourceKey, v.upload_id).catch(() => {});
  await r2.deleteSource(sourceKey);
  await r2.deleteMediaFolder(mediaPrefixFor(v.id));
}
