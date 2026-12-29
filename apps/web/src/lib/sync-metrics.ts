// Sync error measurements: checking what browsers send, saving it, and summarising it.
import type { Pool } from "pg";
import type { SyncReport } from "./room-sync.ts";

const int = (v: unknown, max: number) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;
const num = (v: unknown, max: number) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;

export function parseSyncReport(body: unknown): SyncReport | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const errors = b.errorsMs, steady = b.steady;
  if (b.mode !== "rate" && b.mode !== "seek") return null;
  if (!Array.isArray(errors) || !Array.isArray(steady) || errors.length !== steady.length) return null;
  if (errors.length === 0 || errors.length > 400) return null;
  if (!errors.every((e) => int(e, 3_600_000)) || !steady.every((s) => typeof s === "boolean")) return null;
  if (!int(b.seeks, 10_000) || !int(b.rateFixes, 10_000) || !int(b.stalls, 10_000) || !int(b.stallMs, 3_600_000)) return null;
  if (!num(b.rttMs, 60_000) || !num(b.uncertaintyMs, 30_000)) return null;
  if (b.followSeeks !== undefined && !int(b.followSeeks, 10_000)) return null;
  if (b.leadMs !== undefined && !num(b.leadMs, 1000)) return null;
  if (b.version !== undefined && (typeof b.version !== "string" || !/^v\d{1,3}$/.test(b.version))) return null;
  return {
    mode: b.mode, errorsMs: errors as number[], steady: steady as boolean[], seeks: b.seeks as number,
    rateFixes: b.rateFixes as number, stalls: b.stalls as number, stallMs: b.stallMs as number,
    rttMs: b.rttMs as number, uncertaintyMs: b.uncertaintyMs as number,
    followSeeks: (b.followSeeks as number | undefined) ?? 0, leadMs: b.leadMs as number | undefined,
    version: (b.version as string | undefined) ?? "v1",
  };
}

export async function saveSyncReport(db: Pool, roomId: string, viewer: string, r: SyncReport) {
  await db.query(
    `INSERT INTO sync_reports (room_id, viewer, mode, errors_ms, steady, seeks, follow_seeks, rate_fixes,
       stalls, stall_ms, rtt_ms, uncertainty_ms, lead_ms, version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [roomId, viewer, r.mode, r.errorsMs, r.steady, r.seeks, r.followSeeks ?? 0, r.rateFixes,
     r.stalls, r.stallMs, r.rttMs, r.uncertaintyMs, r.leadMs ?? null, r.version ?? "v1"]
  );
}

// A viewer may report at most once every 10 seconds (they normally send every 30)
export async function reportedRecently(db: Pool, roomId: string, viewer: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM sync_reports WHERE room_id = $1 AND viewer = $2 AND created_at > now() - interval '10 seconds' LIMIT 1`,
    [roomId, viewer]
  );
  return (rowCount ?? 0) > 0;
}

export type SyncSummary = {
  mode: string; version: string; viewers: number; samples: number;
  p50: number; p95: number; steadyP50: number; steadyP95: number;
  medianUncertaintyMs: number; seeks: number; followSeeks: number; rateFixes: number; stalls: number; stallSeconds: number;
  medianLeadMs: number;
};

// p50/p95 per correction method over the last `days` days
export async function syncSummary(db: Pool, days = 30): Promise<SyncSummary[]> {
  const { rows } = await db.query(
    `WITH samples AS (
       SELECT r.mode, r.version, s.err, s.steady
       FROM sync_reports r, unnest(r.errors_ms, r.steady) AS s(err, steady)
       WHERE r.created_at > now() - make_interval(days => $1)
     ), totals AS (
       SELECT mode, version, count(DISTINCT (room_id, viewer))::int AS viewers, sum(seeks)::int AS seeks,
              sum(follow_seeks)::int AS follow_seeks,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY lead_ms) FILTER (WHERE mode = 'rate') AS lead,
              sum(rate_fixes)::int AS rate_fixes, sum(stalls)::int AS stalls, sum(stall_ms)::int AS stall_ms,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY uncertainty_ms) AS unc
       FROM sync_reports WHERE created_at > now() - make_interval(days => $1) GROUP BY mode, version
     )
     SELECT t.mode, t.version, t.viewers, t.seeks, t.follow_seeks, t.lead, t.rate_fixes, t.stalls, t.stall_ms, t.unc,
            count(*)::int AS samples,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY s.err) AS p50,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY s.err) AS p95,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY s.err) FILTER (WHERE s.steady) AS sp50,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY s.err) FILTER (WHERE s.steady) AS sp95
     FROM samples s JOIN totals t USING (mode, version)
     GROUP BY t.mode, t.version, t.viewers, t.seeks, t.follow_seeks, t.lead, t.rate_fixes, t.stalls, t.stall_ms, t.unc
     ORDER BY t.mode, t.version`,
    [days]
  );
  return rows.map((r) => ({
    mode: r.mode, version: r.version, viewers: r.viewers, samples: r.samples,
    p50: Number(r.p50), p95: Number(r.p95), steadyP50: Number(r.sp50), steadyP95: Number(r.sp95),
    medianUncertaintyMs: Number(r.unc), seeks: r.seeks, followSeeks: r.follow_seeks, rateFixes: r.rate_fixes,
    stalls: r.stalls, medianLeadMs: r.lead === null ? NaN : Number(r.lead),
    stallSeconds: Math.round(r.stall_ms / 1000),
  }));
}
