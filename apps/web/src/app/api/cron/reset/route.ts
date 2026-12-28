// Daily demo reset. Vercel Cron calls this once a day (see vercel.json) and sends
// "Authorization: Bearer <CRON_SECRET>". Anyone else gets a 401.
import { getPool } from "@/lib/db.ts";
import { resetDemoData } from "@/lib/reset.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Not allowed." }, { status: 401 });
  }
  return Response.json({ ok: true, ...(await resetDemoData(getPool())) });
}
