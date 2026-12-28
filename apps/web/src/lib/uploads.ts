// Pure helpers for uploads (no network), so they're easy to test.
import { randomBytes } from "node:crypto";

export const PART_SIZE = 10 * 1024 * 1024; // 10 MB pieces; R2 needs at least 5 MB (except the last)

export function planParts(sizeBytes: number) {
  return { partSize: PART_SIZE, partCount: Math.max(1, Math.ceil(sizeBytes / PART_SIZE)) };
}

// 22 random characters: impossible to guess, safe in URLs and R2 keys
export const newVideoId = () => randomBytes(16).toString("base64url");
export const isVideoId = (id: string) => /^[A-Za-z0-9_-]{22}$/.test(id);
export const sourceKeyFor = (videoId: string) => `originals/${videoId}`;
export const mediaPrefixFor = (videoId: string) => `videos/${videoId}/`;

export type NewUpload = {
  title: string;
  licenseNote: string;
  sizeBytes: number;
  durationSec?: number;
  contentType: string;
};

// Check what the browser sent before doing anything with it
export function parseNewUpload(body: unknown): { ok: true; value: NewUpload } | { ok: false; reason: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const title = String(b.title ?? "").trim();
  const licenseNote = String(b.licenseNote ?? "").trim();
  const sizeBytes = Number(b.sizeBytes);
  const durationSec = b.durationSec == null ? undefined : Number(b.durationSec);
  const contentType = String(b.contentType || "application/octet-stream");

  if (!title || title.length > 120) return { ok: false, reason: "Give the video a title (up to 120 characters)." };
  if (licenseNote.length < 3 || licenseNote.length > 300)
    return { ok: false, reason: "Add a license note: who made it and the license (up to 300 characters)." };
  if (b.rightsConfirmed !== true) return { ok: false, reason: "Confirm you have the right to share this video." };
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) return { ok: false, reason: "The file size is missing." };
  if (durationSec !== undefined && !(durationSec >= 0)) return { ok: false, reason: "The video length is invalid." };
  if (!/^(video\/[\w.+-]+|application\/octet-stream)$/.test(contentType))
    return { ok: false, reason: "That doesn't look like a video file." };
  return { ok: true, value: { title, licenseNote, sizeBytes, durationSec, contentType } };
}
