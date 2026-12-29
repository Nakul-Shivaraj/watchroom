// Prints sync error p50/p95 from real viewers: npm run metrics:sync  (optional: days, default 30)
import pg from "pg";
import { syncSummary } from "../src/lib/sync-metrics.ts";

const days = Number(process.argv[2] || 30);
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  const rows = await syncSummary(db, days);
  if (rows.length === 0) console.log("No sync reports yet. Watch something in a room for a minute first.");
  console.log("Sync code versions: v1 = speed nudging; v2 = + lead on every jump; v3 = lead only for unloaded spots (current); v4 = v3 without the lead.\nOnly compare versions measured with the same test routine.");
  const ms = (v: number) => (Number.isFinite(v) ? `${Math.round(v)} ms` : "n/a");
  for (const r of rows) {
    const label = r.mode === "seek" ? "Jump only (Step 2)" : `Speed nudging, sync code ${r.version}`;
    console.log(`\n${label}: ${r.viewers} viewer sessions, ${r.samples} samples, last ${days} days`);
    console.log(`  sync error, all samples:  p50 ${ms(r.p50)}   p95 ${ms(r.p95)}`);
    console.log(`  steady (not within 2 s of a play/pause/seek/jump):  p50 ${ms(r.steadyP50)}   p95 ${ms(r.steadyP95)}`);
    console.log(`  clock estimate could be off by up to (median): ${ms(r.medianUncertaintyMs)}`);
    console.log(`  catch-up jumps: ${r.seeks}   jumps following the room: ${r.followSeeks}   speed corrections: ${r.rateFixes}`);
    console.log(`  buffering stalls: ${r.stalls} (${r.stallSeconds} s)` +
      (Number.isFinite(r.medianLeadMs) ? `   jump lead (median): ${ms(r.medianLeadMs)}` : ""));
  }
} finally {
  await db.end();
}
