"use server";
import { redirect } from "next/navigation";
import { getPool } from "@/lib/db.ts";
import { getCurrentUser } from "@/lib/session.ts";
import { canDelete, deleteVideo, getVideo } from "@/lib/videos.ts";
import { createRoom } from "@/lib/rooms.ts";

export async function deleteVideoAction(id: string, _prev: { error?: string }): Promise<{ error?: string }> {
  const db = getPool();
  const [user, video] = await Promise.all([getCurrentUser(), getVideo(db, id)]);
  if (!video) redirect("/");
  if (!canDelete(user, video)) return { error: "Only the uploader can delete this video." };

  const result = await deleteVideo(db, id);
  if (!result.ok) return { error: result.reason };
  redirect("/");
}

// Start a watch party for this video and go to the new room
export async function startWatchPartyAction(videoId: string, _prev: { error?: string }): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const result = await createRoom(getPool(), user, videoId);
  if (!result.ok) return { error: result.reason };
  redirect(`/r/${result.roomId}`);
}
