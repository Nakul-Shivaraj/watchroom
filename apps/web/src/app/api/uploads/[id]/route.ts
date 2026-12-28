// GET /api/uploads/:id: which parts already arrived (used to resume an upload)
import { listUploadedParts } from "@/lib/r2.ts";
import { planParts } from "@/lib/uploads.ts";
import { ownedVideoOrError } from "@/lib/api.ts";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const found = await ownedVideoOrError((await ctx.params).id);
  if ("error" in found) return found.error;
  const { video } = found;

  const plan = planParts(Number(video.size_bytes));
  const uploadedParts =
    video.status === "uploading" && video.upload_id
      ? (await listUploadedParts(video.source_key, video.upload_id)).map((p) => p.partNumber)
      : [];
  return Response.json({ videoId: video.id, status: video.status, ...plan, uploadedParts });
}
