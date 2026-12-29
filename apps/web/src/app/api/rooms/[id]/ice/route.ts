// GET /api/rooms/:id/ice  (Authorization: Bearer <room pass>) -> servers for voice connections
import { jsonError } from "@/lib/api.ts";
import { isRoomId, verifyRoomToken } from "@/lib/rooms.ts";
import { iceServers } from "@/lib/ice.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const token = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  const claims = isRoomId(id) ? verifyRoomToken(token) : null;
  if (!claims || claims.r !== id) return jsonError(401, "Not a member of this room.");
  return Response.json(await iceServers(), { headers: { "Cache-Control": "no-store" } });
}
