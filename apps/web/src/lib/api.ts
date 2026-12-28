// Small helpers shared by the API routes
import { getPool } from "./db.ts";
import { getCurrentUser } from "./session.ts";
import { getOwnedVideo } from "./videos.ts";
import { isVideoId } from "./uploads.ts";

export const jsonError = (status: number, error: string) => Response.json({ error }, { status });

// The logged-in user and one of their videos, or an error response to send back
export async function ownedVideoOrError(id: string) {
  const user = await getCurrentUser();
  if (!user) return { error: jsonError(401, "Log in first.") };
  if (!isVideoId(id)) return { error: jsonError(404, "Video not found.") };
  const video = await getOwnedVideo(getPool(), user, id);
  if (!video) return { error: jsonError(404, "Video not found.") };
  return { user, video };
}
