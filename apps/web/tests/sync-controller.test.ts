import { describe, expect, it } from "vitest";
import { SYNC, SeekLead, correctionFor, isBuffered, percentile, rateCorrection } from "@/lib/room-sync.ts";

describe("speed correction rules", () => {
  it("leaves small drift alone", () => {
    expect(rateCorrection(0.03, 10, false)).toEqual({ rate: 1, correcting: false });
  });
  it("speeds up when behind, slows down when ahead, never past 10%", () => {
    expect(rateCorrection(-0.1, 10, false).rate).toBeCloseTo(1.05);
    expect(rateCorrection(0.1, 10, false).rate).toBeCloseTo(0.95);
    expect(rateCorrection(-0.8, 10, false).rate).toBeCloseTo(1.1);
  });
  it("keeps correcting until within 15 ms (no flip-flopping at the edge)", () => {
    expect(rateCorrection(0.03, 10, true).correcting).toBe(true);
    expect(rateCorrection(0.01, 10, true)).toEqual({ rate: 1, correcting: false });
  });
  it("jumps when more than 1 s off", () => {
    expect(rateCorrection(-2.5, 42, false)).toEqual({ rate: 1, seekTo: 42, correcting: false });
  });
  it("percentile works", () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(v, 50)).toBe(50);
    expect(percentile(v, 95)).toBe(95);
    expect(percentile([], 50)).toBeNaN();
  });
});

// A pretend viewer, run for a few minutes of simulated time.
// - The video's own clock runs 0.3% fast (real devices drift a little)
// - Our idea of the server clock is off by a random amount within +-15 ms, changing as pings come in
// - Jumping (seeking) takes 150 ms during which the video doesn't move
// - Optional: one 3-second buffering stall
function simulate(mode: "rate" | "seek", opts: { stallAt?: number } = {}) {
  const stalls = opts.stallAt !== undefined ? [opts.stallAt] : [];
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const dt = 0.05;            // simulate in 50 ms steps
  const tick = 0.25;          // the controller runs every 250 ms (like the real one)
  const deviceSpeed = 1.003;
  let t = 0, local = 0, rate = 1, correcting = false, frozenUntil = 0, offsetErr = 0;
  let seeks = 0, rateFixes = 0;
  const errors: number[] = [];
  for (let step = 0; t < 180; step++) {
    t += dt;
    const stalled = stalls.some((at) => t > at && t < at + 3);
    if (t >= frozenUntil && !stalled) local += dt * rate * deviceSpeed;
    if (step % Math.round(3 / dt) === 0) offsetErr = (rand() - 0.5) * 0.03; // new ping every 3 s
    if (step % Math.round(tick / dt) !== 0 || stalled || t < frozenUntil) continue;

    const expected = t + offsetErr;        // what we think the room is at
    const drift = local - expected;
    errors.push(Math.abs(local - t) * 1000); // true error, measured against the real server timeline
    if (mode === "rate") {
      const c = rateCorrection(drift, expected, correcting);
      if (c.correcting && !correcting) rateFixes++;
      correcting = c.correcting;
      rate = c.rate;
      if (c.seekTo !== undefined) { local = c.seekTo; frozenUntil = t + 0.15; seeks++; }
    } else {
      const c = correctionFor(local, expected);
      if (c) { local = c.seekTo; frozenUntil = t + 0.15; seeks++; }
    }
  }
  const steady = errors.slice(40); // skip the first 10 s
  return { p50: percentile(steady, 50), p95: percentile(steady, 95), seeks, rateFixes };
}

describe("jump lead", () => {
  it("knows which spots are already downloaded", () => {
    const ranges = [{ start: 0, end: 30 }, { start: 60, end: 70 }];
    expect(isBuffered(ranges, 12)).toBe(true);    // loaded: near-instant jump, no lead
    expect(isBuffered(ranges, 45)).toBe(false);   // not loaded: use the lead
    expect(isBuffered(ranges, 29.9)).toBe(false); // right at the edge counts as not loaded
    expect(isBuffered([], 5)).toBe(false);
  });

  it("learns how long unloaded jumps take, and ignores wild landings", () => {
    const lead = new SeekLead(0);
    for (let i = 0; i < 12; i++) lead.learn(lead.value - 0.6); // each landing: 600 ms load time minus our lead
    expect(lead.value).toBeCloseTo(0.6, 2);
    lead.learn(-3);
    expect(lead.value).toBeCloseTo(0.6, 2);
  });
});

describe("simulated viewer (180 s, clock error up to 15 ms, video 0.3% fast)", () => {
  it("rate method keeps p95 under 50 ms without jumping", () => {
    const r = simulate("rate");
    expect(r.p95).toBeLessThan(50);
    expect(r.seeks).toBe(0);
  });

  it("seek-only method (Step 2) drifts much further before fixing", () => {
    const rate = simulate("rate"), seek = simulate("seek");
    expect(seek.p95).toBeGreaterThan(rate.p95 * 5);
  });

  it("after a 3 s buffering stall, it jumps once and settles back under 100 ms", () => {
    const r = simulate("rate", { stallAt: 60 });
    expect(r.seeks).toBe(1);
    expect(r.p50).toBeLessThan(30);
  });

  it("prints the numbers (for the README)", () => {
    const rows = {
      rate: simulate("rate"), seek: simulate("seek"), rateWithStall: simulate("rate", { stallAt: 60 }),
    };
    console.log(JSON.stringify(rows));
    expect(SYNC.deadZoneSec).toBeLessThan(SYNC.hardSeekSec);
  });
});
