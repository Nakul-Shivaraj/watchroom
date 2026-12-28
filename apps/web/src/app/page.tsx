import Link from "next/link";
import { getPool } from "@/lib/db.ts";
import { getCurrentUser } from "@/lib/session.ts";
import { formatMB, getUsage } from "@/lib/quota.ts";
import { listMyVideos, listSeededVideos } from "@/lib/videos.ts";
import { publicMediaUrl } from "@/lib/r2.ts";
import { formatDuration } from "@/lib/format.ts";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  uploading: "Upload not finished",
  uploaded: "Checking",
  queued: "Waiting to transcode",
  transcoding: "Transcoding",
  ready: "Ready",
  failed: "Failed",
};

type Card = { id: string; title: string; duration_sec: string | null; status?: string };

function VideoGrid({ videos }: { videos: Card[] }) {
  return (
    <ul className="grid">
      {videos.map((v) => {
        const ready = !v.status || v.status === "ready";
        return (
          <li key={v.id}>
            <Link href={`/v/${v.id}`} className="card">
              <div className="thumb">
                {ready ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={publicMediaUrl(`videos/${v.id}/thumb.jpg`)} alt="" loading="lazy" />
                ) : (
                  <span className={`status status-${v.status}`}>{STATUS_LABEL[v.status!] ?? v.status}</span>
                )}
                {ready && v.duration_sec && <span className="length">{formatDuration(v.duration_sec)}</span>}
              </div>
              <span className="card-title">{v.title}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default async function Home() {
  const db = getPool();
  const [user, demos] = await Promise.all([getCurrentUser(), listSeededVideos(db)]);

  const demoSection = demos.length > 0 && (
    <>
      <h2>Demo videos</h2>
      <VideoGrid videos={demos} />
    </>
  );

  if (!user) {
    return (
      <main>
        <h1>Watch videos together, in sync.</h1>
        <p className="lede">
          Upload a clip, share the link, and press play at the same moment as your friends.
        </p>
        <Link className="button" href="/login">Log in to upload</Link>
        {demoSection}
      </main>
    );
  }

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
        <VideoGrid videos={videos} />
      )}
      {demoSection}
    </main>
  );
}
