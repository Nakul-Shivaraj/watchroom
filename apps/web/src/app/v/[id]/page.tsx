import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPool } from "@/lib/db.ts";
import { getCurrentUser } from "@/lib/session.ts";
import { canDelete, getVideo } from "@/lib/videos.ts";
import { isVideoId } from "@/lib/uploads.ts";
import { publicMediaUrl } from "@/lib/r2.ts";
import { formatDuration } from "@/lib/format.ts";
import Player from "./Player.tsx";
import DeleteButton from "./DeleteButton.tsx";
import StatusWatcher from "./StatusWatcher.tsx";
import CopyLink from "./CopyLink.tsx";
import StartParty from "./StartParty.tsx";
import Link from "next/link";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

const STATUS_TEXT: Record<string, string> = {
  uploading: "This upload didn't finish. Pick the same file on the upload page to continue it.",
  uploaded: "Checking the video…",
  queued: "Waiting for the transcoder…",
  transcoding: "Making the different quality versions…",
  failed: "This video couldn't be processed.",
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const video = isVideoId(id) ? await getVideo(getPool(), id) : null;
  return {
    title: video ? `${video.title} | WatchRoom` : "WatchRoom",
    // Unlisted: anyone with the link can watch, but search engines shouldn't list it
    robots: video?.is_seeded ? undefined : { index: false, follow: false },
  };
}

export default async function VideoPage({ params }: Props) {
  const { id } = await params;
  if (!isVideoId(id)) notFound();
  const db = getPool();
  const [video, user] = await Promise.all([getVideo(db, id), getCurrentUser()]);
  if (!video) notFound();
  const mine = canDelete(user, video);

  if (video.status !== "ready") {
    if (!mine) notFound(); // unfinished videos are only visible to their uploader
    return (
      <main>
        <h1>{video.title}</h1>
        <p className={video.status === "failed" ? "error" : "lede"}>{STATUS_TEXT[video.status]}</p>
        {video.error && <p className="note">{video.error}</p>}
        <StatusWatcher id={video.id} status={video.status} />
        <DeleteButton id={video.id} />
      </main>
    );
  }

  return (
    <main className="watch">
      <Player
        src={publicMediaUrl(`videos/${video.id}/master.m3u8`)}
        poster={publicMediaUrl(`videos/${video.id}/thumb.jpg`)}
      />
      <h1>{video.title}</h1>
      <p className="note">
        {formatDuration(video.duration_sec)} long. License: {video.license_note}
      </p>
      <div className="actions">
        {user ? <StartParty videoId={video.id} /> : <Link className="button" href="/login">Log in to start a watch party</Link>}
        <CopyLink />
        {mine && <DeleteButton id={video.id} />}
      </div>
    </main>
  );
}
