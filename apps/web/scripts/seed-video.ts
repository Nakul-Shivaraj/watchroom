// Adds a demo video that everyone sees on the home page and that the daily reset keeps.
// Use only open-license films (like Blender's) or your own clips.
//
//   npm run seed:video -- "C:\path\sintel-trailer.mp4" "Sintel (trailer)" "Blender Foundation, CC BY 3.0"
//
// Needs PulseQueue running (it does the transcoding). Run `npm run db:seed` once first.
import { stat } from "node:fs/promises";
import pg from "pg";
import { probe } from "../src/lib/probe.ts";
import { putSourceFile } from "../src/lib/r2.ts";
import { newVideoId, sourceKeyFor } from "../src/lib/uploads.ts";
import { queueTranscode, syncStatus } from "../src/lib/videos.ts";
import { MAX_UPLOAD_BYTES } from "../src/lib/limits.ts";
import { publicMediaUrl } from "../src/lib/r2.ts";

const [file, title, licenseNote] = process.argv.slice(2);
if (!file || !title || !licenseNote) {
  console.error('Usage: npm run seed:video -- "<file>" "<title>" "<license note>"');
  process.exit(1);
}

const { size } = await stat(file);
if (size > MAX_UPLOAD_BYTES) throw new Error("File is over 200 MB");
const check = await probe(file);
if (!check.ok) throw new Error(check.reason);

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  const owner = await db.query(`SELECT id FROM users WHERE email = 'library@watchroom.dev'`);
  if (!owner.rows[0]) throw new Error("Run `npm run db:seed` first (it creates the library account)");

  const id = newVideoId();
  const key = sourceKeyFor(id);
  await db.query(
    `INSERT INTO videos (id, owner_id, title, license_note, status, size_bytes, duration_sec, width, height, is_seeded, source_key)
     VALUES ($1, $2, $3, $4, 'uploaded', $5, $6, $7, $8, true, $9)`,
    [id, owner.rows[0].id, title, licenseNote, size, check.info.durationSec, check.info.width, check.info.height, key]
  );
  console.log(`uploading ${(size / 1024 / 1024).toFixed(1)} MB to R2...`);
  try {
    await putSourceFile(key, file, "video/mp4");
  } catch (err) {
    await db.query(`DELETE FROM videos WHERE id = $1`, [id]);
    throw err;
  }

  let reply = await queueTranscode(db, id, key);
  console.log(`status: ${reply.status}${reply.error ? ` (${reply.error})` : ""}`);
  for (let i = 0; i < 400 && reply.status !== "ready" && reply.status !== "failed"; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const v = (await db.query(`SELECT * FROM videos WHERE id = $1`, [id])).rows[0];
    const next = await syncStatus(db, v);
    if (next.status !== reply.status) console.log(`status: ${next.status}`);
    reply = next;
  }
  if (reply.status === "ready") {
    console.log(`ready: /v/${id}`);
    console.log(`playlist: ${publicMediaUrl(`videos/${id}/master.m3u8`)}`);
  } else {
    console.log(`not ready: ${reply.status} ${reply.error ?? ""}`);
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
