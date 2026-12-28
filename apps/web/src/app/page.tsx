import Link from "next/link";
import { getPool } from "@/lib/db.ts";
import { getCurrentUser } from "@/lib/session.ts";
import { formatMB, getUsage } from "@/lib/quota.ts";
import { listMyVideos } from "@/lib/videos.ts";

const STATUS_LABEL: Record<string, string> = {
  uploading: "Upload not finished",
  uploaded: "Checking",
  queued: "Waiting to transcode",
  transcoding: "Transcoding",
  ready: "Ready",
  failed: "Failed",
};

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getCurrentUser();

  if (!user) {
    return (
      <main>
        <h1>Watch videos together, in sync.</h1>
        <p className="lede">
          Upload a clip, share the link, and press play at the same moment as your friends.
        </p>
        <Link className="button" href="/login">Log in to upload</Link>
      </main>
    );
  }

  const db = getPool();
  const [usage, videos] = await Promise.all([getUsage(db, user.id), listMyVideos(db, user.id)]);
  const percent = Math.min(100, Math.round((usage.usedBytes / user.quotaBytes) * 100));

  return (
    <main>
      <h1>Your videos</h1>
      <div className="meter">
        <div className="meter-track" role="progressbar" aria-label="Storage used"
          aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className="meter-fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="note">
          {formatMB(usage.usedBytes)} of {formatMB(user.quotaBytes)} used.{" "}
          {usage.uploadsToday} of {user.dailyUploadLimit} uploads today.
          {user.isDemo && " Demo uploads are cleared every day."}
        </p>
      </div>
      <div className="actions">
        <Link className="button" href="/upload">Upload a video</Link>
      </div>
      <h2>Uploads</h2>
      {videos.length === 0 ? (
        <div className="empty">No videos yet. Upload one to get started.</div>
      ) : (
        <ul className="video-list">
          {videos.map((v) => (
            <li key={v.id}>
              <span>{v.title}</span>
              <span className={`status status-${v.status}`} title={v.error ?? undefined}>
                {STATUS_LABEL[v.status] ?? v.status}
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
