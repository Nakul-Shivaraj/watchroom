import Link from "next/link";
import { getPool } from "@/lib/db.ts";
import { getCurrentUser } from "@/lib/session.ts";
import { formatMB, getUsage } from "@/lib/quota.ts";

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

  const usage = await getUsage(getPool(), user.id);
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
      <h2>Uploads</h2>
      <div className="empty">No videos yet.</div>
    </main>
  );
}
