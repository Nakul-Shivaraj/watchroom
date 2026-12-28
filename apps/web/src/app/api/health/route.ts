import { getPool } from "@/lib/db.ts";

export const dynamic = "force-dynamic";

// Quick check that the app can reach the database
export async function GET() {
  try {
    await getPool().query("SELECT 1");
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false, error: "database unreachable" }, { status: 503 });
  }
}
