// POST /api/rooms/:id/sync-report  (Authorization: Bearer <room pass>)
// Viewers send how far off they were, every 30 s. Only people with a valid pass for this room can report.
import { getPool } from "@/lib/db.ts";
import { jsonError } from "@/lib/api.ts";
import { hashViewer, isRoomId, verifyRoomToken } from "@/lib/rooms.ts";
import { parseSyncReport, reportedRecently, saveSyncReport } from "@/lib/sync-metrics.ts";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const token = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  const claims = isRoomId(id) ? verifyRoomToken(token) : null;
  if (!claims || claims.r !== id) return jsonError(401, "Not a member of this room.");

  const report = parseSyncReport(await req.json().catch(() => null));
  if (!report) return jsonError(400, "Invalid report.");

  const db = getPool();
  const viewer = hashViewer(claims.u);
  if (await reportedRecently(db, id, viewer)) return jsonError(429, "Too many reports.");
  await saveSyncReport(db, id, viewer, report);
  return new Response(null, { status: 204 });
}
