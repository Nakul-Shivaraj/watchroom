// Daily demo reset: removes demo users' uploads (database rows AND R2 files),
// keeps the seeded demo videos, then sweeps up any R2 files that no video owns
// (for example from a transcode that finished after its video was deleted).
import type { Pool } from "pg";
import * as r2 from "./r2.ts";
import { removeVideoFiles } from "./videos.ts";

export type ResetReport = { roomsDeleted: number; videosDeleted: number; orphanFoldersDeleted: number; orphanOriginalsDeleted: number; sessionsDeleted: number };

export async function resetDemoData(db: Pool): Promise<ResetReport> {
  // Rooms demo users started (rooms on their own videos also go when the videos go)
  const rooms = await db.query(`DELETE FROM rooms WHERE created_by IN (SELECT id FROM users WHERE is_demo)`);

  const { rows } = await db.query(
    `SELECT v.id, v.source_key, v.upload_id FROM videos v JOIN users u ON u.id = v.owner_id
     WHERE u.is_demo AND NOT v.is_seeded`
  );
  for (const v of rows) {
    await removeVideoFiles(v);
    await db.query(`DELETE FROM videos WHERE id = $1`, [v.id]);
  }

  // Sweep: anything in R2 whose video no longer exists
  const known = new Set((await db.query(`SELECT id FROM videos`)).rows.map((r) => r.id));
  let orphanFoldersDeleted = 0;
  for (const id of await r2.listMediaVideoIds()) {
    if (!known.has(id)) { await r2.deleteMediaFolder(`videos/${id}/`); orphanFoldersDeleted++; }
  }
  const sources = await r2.listSources();
  let orphanOriginalsDeleted = 0;
  for (const key of sources.keys) {
    if (!known.has(key.slice("originals/".length))) { await r2.deleteSource(key); orphanOriginalsDeleted++; }
  }
  for (const u of sources.unfinished) {
    if (!known.has(u.key.slice("originals/".length))) await r2.abortUpload(u.key, u.uploadId).catch(() => {});
  }

  const sessions = await db.query(`DELETE FROM sessions WHERE expires_at < now()`);
  return { roomsDeleted: rooms.rowCount ?? 0, videosDeleted: rows.length, orphanFoldersDeleted, orphanOriginalsDeleted, sessionsDeleted: sessions.rowCount ?? 0 };
}
