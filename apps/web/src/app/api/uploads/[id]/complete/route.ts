// POST /api/uploads/:id/complete: join the parts, check the video, queue the transcode
import { getPool } from "@/lib/db.ts";
import { finishUpload } from "@/lib/videos.ts";
import { ownedVideoOrError } from "@/lib/api.ts";

// ffprobe on a big file over the network can take a few seconds
export const maxDuration = 60;

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const found = await ownedVideoOrError((await ctx.params).id);
  if ("error" in found) return found.error;
  const reply = await finishUpload(getPool(), found.video);
  return Response.json(reply, { status: reply.status === "uploading" ? 409 : 200 });
}
