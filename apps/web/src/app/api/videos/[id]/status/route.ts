// GET /api/videos/:id/status: current state, refreshed from PulseQueue while transcoding
import { getPool } from "@/lib/db.ts";
import { syncStatus } from "@/lib/videos.ts";
import { ownedVideoOrError } from "@/lib/api.ts";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const found = await ownedVideoOrError((await ctx.params).id);
  if ("error" in found) return found.error;
  return Response.json(await syncStatus(getPool(), found.video));
}
