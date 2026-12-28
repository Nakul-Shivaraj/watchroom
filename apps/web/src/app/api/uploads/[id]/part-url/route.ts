// POST /api/uploads/:id/part-url  { partNumber }: a 1-hour signed link to upload one part to R2
import { signPartUrl } from "@/lib/r2.ts";
import { planParts } from "@/lib/uploads.ts";
import { jsonError, ownedVideoOrError } from "@/lib/api.ts";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const found = await ownedVideoOrError((await ctx.params).id);
  if ("error" in found) return found.error;
  const { video } = found;
  if (video.status !== "uploading" || !video.upload_id) return jsonError(409, "This upload is already finished.");

  const partNumber = Number((await req.json().catch(() => ({}))).partNumber);
  const { partCount } = planParts(Number(video.size_bytes));
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > partCount)
    return jsonError(400, "Invalid part number.");

  return Response.json({ url: await signPartUrl(video.source_key, video.upload_id, partNumber) });
}
