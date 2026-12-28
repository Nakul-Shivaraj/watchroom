// Prints sync error p50/p95 from real viewers: npm run metrics:sync  (optional: days, default 30)
import pg from "pg";
import { syncSummary } from "../src/lib/sync-metrics.ts";

const days = Number(process.argv[2] || 30);
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  const rows = await syncSummary(db, days);
  if (rows.length === 0) console.log("No sync reports yet. Watch something in a room for a minute first.");
  const ms = (v: number) => (Number.isFinite(v) ? `${Math.round(v)} ms` : "n/a");
  for (const r of rows) {
    console.log(`\n${r.mode === "rate" ? "Speed nudging (Step 3)" : "Jump only (Step 2)"}: ${r.viewers} viewer sessions, ${r.samples} samples, last ${days} days`);
    console.log(`  sync error, all samples:  p50 ${ms(r.p50)}   p95 ${ms(r.p95)}`);
    console.log(`  steady (not within 2 s of a play/pause/seek/jump):  p50 ${ms(r.steadyP50)}   p95 ${ms(r.steadyP95)}`);
    console.log(`  clock estimate could be off by up to (median): ${ms(r.medianUncertaintyMs)}`);
    console.log(`  catch-up jumps: ${r.seeks}   speed corrections: ${r.rateFixes}   buffering stalls: ${r.stalls} (${r.stallSeconds} s)`);
  }
} finally {
  await db.end();
}
