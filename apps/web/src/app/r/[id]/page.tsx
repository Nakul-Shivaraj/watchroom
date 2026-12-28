import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPool } from "@/lib/db.ts";
import { getCurrentUser } from "@/lib/session.ts";
import { defaultNickname, getRoom, isRoomId } from "@/lib/rooms.ts";
import { publicMediaUrl } from "@/lib/r2.ts";
import RoomClient from "./RoomClient.tsx";

export const dynamic = "force-dynamic";
// Room links are private invites: keep them out of search engines
export const metadata: Metadata = { title: "Watch party | WatchRoom", robots: { index: false, follow: false } };

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isRoomId(id)) notFound();
  const [room, user] = await Promise.all([getRoom(getPool(), id), getCurrentUser()]);
  if (!room || room.status !== "ready") notFound();

  return (
    <main className="watch">
      <RoomClient
        roomId={room.id}
        src={publicMediaUrl(`videos/${room.video_id}/master.m3u8`)}
        poster={publicMediaUrl(`videos/${room.video_id}/thumb.jpg`)}
        title={room.title}
        licenseNote={room.license_note}
        loggedInName={user ? defaultNickname(user.email) : null}
      />
    </main>
  );
}
