// Rooms: created by logged-in users, joined by anyone with the link.
// To join, the browser gets a short-lived signed pass from us and shows it to the
// Go room server, which checks the signature with the same secret (ROOM_TOKEN_SECRET).
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import type { User } from "./auth.ts";

export const ROOMS_PER_DAY = 20;
export const TOKEN_HOURS = 12;

export const newRoomId = () => randomBytes(16).toString("base64url");
export const isRoomId = (id: string) => /^[A-Za-z0-9_-]{22}$/.test(id);

function secret(): string {
  const s = process.env.ROOM_TOKEN_SECRET;
  if (!s || s.length < 32) throw new Error("ROOM_TOKEN_SECRET must be set (32+ characters, same as the room server)");
  return s;
}

// Same format the Go server checks: base64url(JSON) + "." + base64url(HMAC-SHA256)
export type RoomClaims = { r: string; v: string; n: string; u: string; c: boolean; exp: number };

export function signRoomToken(claims: RoomClaims, key = secret()): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

// Nicknames: trimmed, no control characters, 1 to 30 characters
export function cleanNickname(raw: unknown): string | null {
  const name = String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  return name.length >= 1 && [...name].length <= 30 ? name : null;
}

// A guest's id lives only in their own browser. Others in the room see a one-way
// scrambled version, so they can't copy it to take over that guest's spot.
export function guestUid(guestId: unknown, key = secret()): string | null {
  const id = String(guestId ?? "");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;
  return "g:" + createHmac("sha256", key).update(`guest:${id}`).digest("base64url").slice(0, 22);
}

export const defaultNickname = (email: string) => email.split("@")[0].slice(0, 30);

export async function createRoom(db: Pool, user: User, videoId: string)
  : Promise<{ ok: true; roomId: string } | { ok: false; reason: string }> {
  const video = await db.query(`SELECT status FROM videos WHERE id = $1`, [videoId]);
  if (video.rows[0]?.status !== "ready") return { ok: false, reason: "That video isn't ready to watch." };

  const today = await db.query(
    `SELECT count(*)::int AS n FROM rooms WHERE created_by = $1 AND created_at > now() - interval '24 hours'`,
    [user.id]
  );
  if (today.rows[0].n >= ROOMS_PER_DAY) return { ok: false, reason: "You've started a lot of watch parties today. Try again tomorrow." };

  const roomId = newRoomId();
  await db.query(`INSERT INTO rooms (id, video_id, created_by) VALUES ($1, $2, $3)`, [roomId, videoId, user.id]);
  return { ok: true, roomId };
}

export async function getRoom(db: Pool, id: string) {
  const { rows } = await db.query(
    `SELECT r.id, r.video_id, r.created_by, v.title, v.license_note, v.status, v.duration_sec
     FROM rooms r JOIN videos v ON v.id = r.video_id WHERE r.id = $1`,
    [id]
  );
  return (rows[0] ?? null) as null | {
    id: string; video_id: string; created_by: string; title: string; license_note: string;
    status: string; duration_sec: string | null;
  };
}

// Where browsers find the room server (ws:// for the socket, http:// for the wake-up check)
export function roomServerUrls() {
  const base = (process.env.ROOM_SERVER_URL || "http://localhost:8080").replace(/\/$/, "");
  return { wsUrl: base.replace(/^http/, "ws") + "/ws", healthUrl: base + "/health" };
}

// Check a pass we signed (used when a viewer sends sync measurements)
export function verifyRoomToken(token: string, key = secret()): RoomClaims | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", key).update(payload).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as RoomClaims;
    return claims.exp * 1000 > Date.now() ? claims : null;
  } catch {
    return null;
  }
}

export const hashViewer = (uid: string) => createHash("sha256").update(uid).digest("base64url").slice(0, 16);
