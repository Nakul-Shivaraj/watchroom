// POST /api/rooms/:id/token  { name, guestId }  ->  a 12-hour pass for the room server
import { getPool } from "@/lib/db.ts";
import { getCurrentUser } from "@/lib/session.ts";
import { jsonError } from "@/lib/api.ts";
import {
  TOKEN_HOURS, cleanNickname, defaultNickname, getRoom, guestUid, isRoomId, roomServerUrls, signRoomToken,
} from "@/lib/rooms.ts";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const room = isRoomId(id) ? await getRoom(getPool(), id) : null;
  if (!room || room.status !== "ready") return jsonError(404, "Room not found.");

  const body = await req.json().catch(() => ({}));
  const user = await getCurrentUser();

  let uid: string | null;
  let name = cleanNickname(body.name);
  if (user) {
    uid = `u:${user.id}`;
    name ??= defaultNickname(user.email);
  } else {
    uid = guestUid(body.guestId);
    if (!uid) return jsonError(400, "Missing guest id.");
    if (!name) return jsonError(400, "Pick a nickname (up to 30 characters).");
  }

  const exp = Math.floor(Date.now() / 1000) + TOKEN_HOURS * 3600;
  const token = signRoomToken({ r: room.id, v: room.video_id, n: name, u: uid, c: user?.id === room.created_by, exp });
  return Response.json({ token, name, uid, expiresAt: exp * 1000, ...roomServerUrls() });
}
