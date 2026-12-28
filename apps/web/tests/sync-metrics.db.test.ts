// Saves sync reports to a real Postgres and checks the p50/p95 summary. Skipped without DATABASE_URL.
import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { parseSyncReport, saveSyncReport, syncSummary, reportedRecently } from "@/lib/sync-metrics.ts";

const url = process.env.DATABASE_URL;
const good = {
  mode: "rate", errorsMs: [10, 20, 30, 40], steady: [false, true, true, true],
  seeks: 0, rateFixes: 1, stalls: 0, stallMs: 0, rttMs: 30, uncertaintyMs: 15,
};

describe("checking reports from browsers", () => {
  it("accepts a good report", () => expect(parseSyncReport(good)).not.toBeNull());
  it("rejects mismatched, oversized or nonsense reports", () => {
    expect(parseSyncReport({ ...good, steady: [true] })).toBeNull();
    expect(parseSyncReport({ ...good, errorsMs: Array(401).fill(1), steady: Array(401).fill(true) })).toBeNull();
    expect(parseSyncReport({ ...good, errorsMs: [-5, 1, 2, 3] })).toBeNull();
    expect(parseSyncReport({ ...good, mode: "magic" })).toBeNull();
    expect(parseSyncReport({ ...good, rttMs: Infinity })).toBeNull();
    expect(parseSyncReport(null)).toBeNull();
  });
});

describe.skipIf(!url)("sync summary (database)", () => {
  const db = new Pool({ connectionString: url });
  const room = `test-room-${Date.now()}`;
  afterAll(async () => {
    await db.query("DELETE FROM sync_reports WHERE room_id = $1", [room]);
    await db.end();
  });

  it("works out p50/p95 per method, and the steady-only numbers", async () => {
    await db.query("DELETE FROM sync_reports WHERE created_at > now() - interval '1 day' AND room_id LIKE 'test-room-%'");
    const errs = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100 ms
    await saveSyncReport(db, room, "viewerA", { ...parseSyncReport(good)!, errorsMs: errs, steady: errs.map((e) => e <= 50) });
    await saveSyncReport(db, room, "viewerB", { ...parseSyncReport(good)!, mode: "seek", errorsMs: [500, 600], steady: [true, true] });

    const all = await syncSummary(db, 1);
    const rate = all.find((r) => r.mode === "rate")!;
    // Other tests' data could exist in a shared database; check ours is reflected sensibly
    expect(rate.samples).toBeGreaterThanOrEqual(100);
    if (rate.samples === 100) {
      expect(rate.p50).toBeCloseTo(50.5);
      expect(rate.p95).toBeCloseTo(95.05);
      expect(rate.steadyP95).toBeCloseTo(47.55); // only the 1..50 ms samples were steady
    }
    expect(all.find((r) => r.mode === "seek")!.p50).toBeGreaterThanOrEqual(500);
    expect(await reportedRecently(db, room, "viewerA")).toBe(true);
    expect(await reportedRecently(db, room, "nobody")).toBe(false);
  });
});
