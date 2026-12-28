// POST /api/uploads: start an upload (checks limits, creates the R2 multipart upload)
import { getPool } from "@/lib/db.ts";
import { getCurrentUser } from "@/lib/session.ts";
import { parseNewUpload } from "@/lib/uploads.ts";
import { createUpload } from "@/lib/videos.ts";
import { jsonError } from "@/lib/api.ts";

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return jsonError(401, "Log in to upload.");

  const parsed = parseNewUpload(await req.json().catch(() => null));
  if (!parsed.ok) return jsonError(400, parsed.reason);

  const result = await createUpload(getPool(), user, parsed.value);
  if (!result.ok) return jsonError(result.httpStatus, result.reason);
  return Response.json(result, { status: 201 });
}
