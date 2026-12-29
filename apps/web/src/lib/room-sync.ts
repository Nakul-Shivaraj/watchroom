// The math for staying in sync, with no browser code (so it's easy to test).
//
// The room server is the source of truth. It sends a PlayState: "at server time
// updatedAt, the video was at `position`, and it's playing (or paused)".
// Each viewer works out where the video should be *now* on the server's clock.
// Viewers' clocks differ from the server's, so we measure that difference (the
// "offset") the way NTP does: send a ping with our time, the server stamps when it
// got it and when it replied, and we note when the reply arrived.

export type PlayState = {
  videoId: string;
  playing: boolean;
  position: number;  // seconds, at updatedAt
  updatedAt: number; // server time, ms
  version: number;
};

// Where the video should be at server time `serverNowMs`
export function expectedPosition(s: PlayState, serverNowMs: number, duration = Infinity): number {
  const pos = s.playing ? s.position + (serverNowMs - s.updatedAt) / 1000 : s.position;
  return Math.min(Math.max(0, pos), duration);
}

// One ping: t0 = we sent, t1 = server got it, t2 = server replied, t3 = we got the reply (all ms)
export type ClockSample = { t0: number; t1: number; t2: number; t3: number };

// How far ahead the server's clock is compared to ours
export const sampleOffset = (s: ClockSample) => ((s.t1 - s.t0) + (s.t2 - s.t3)) / 2;
// Time spent on the network, there and back
export const sampleRtt = (s: ClockSample) => (s.t3 - s.t0) - (s.t2 - s.t1);

// Keeps recent pings and trusts the one with the shortest round trip
// (a quick round trip leaves the least room for error).
export class Clock {
  private samples: ClockSample[] = [];
  constructor(private keep = 10, private now: () => number = Date.now) {}

  add(s: ClockSample) {
    this.samples.push(s);
    if (this.samples.length > this.keep) this.samples.shift();
  }
  get ready() { return this.samples.length > 0; }
  private best() {
    return this.samples.reduce((a, b) => (sampleRtt(b) < sampleRtt(a) ? b : a));
  }
  offset() { return this.ready ? sampleOffset(this.best()) : 0; }
  rtt() { return this.ready ? sampleRtt(this.best()) : NaN; }
  // How wrong the offset could be: at most half the round trip of the ping we trust
  uncertaintyMs() { return this.ready ? this.rtt() / 2 : NaN; }
  serverNow() { return this.now() + this.offset(); }
}

// ---- Step 2 method ("seek"): jump when more than 0.75 s off, otherwise do nothing ----
export const SEEK_THRESHOLD_SEC = 0.75;

export function correctionFor(localSec: number, expectedSec: number, threshold = SEEK_THRESHOLD_SEC)
  : { seekTo: number } | null {
  return Math.abs(localSec - expectedSec) > threshold ? { seekTo: expectedSec } : null;
}

// ---- Step 3 method ("rate"): nudge the speed for small drift, jump for big drift ----
//
//   |drift| under 40 ms ........ leave it alone (normal 1x speed)
//   40 ms to 1 s ............... play up to 10% faster or slower until within 15 ms
//   over 1 s ................... jump to where we should be (after buffering, a late tab, etc.)
//
// "drift" = our position minus the expected position (positive = we're ahead).
export const SYNC = {
  deadZoneSec: 0.04,   // start correcting above this
  settleSec: 0.015,    // stop correcting once this close (a gap between the two avoids flip-flopping)
  hardSeekSec: 1.0,    // further off than this: jump
  maxRateChange: 0.1,  // never faster than 1.1x or slower than 0.9x
  gain: 0.5,           // speed change per second of drift (0.2 s behind -> 1.1x... capped)
};

export type SyncMode = "rate" | "seek";
export type Correction = { rate: number; seekTo?: number; correcting: boolean };

export function rateCorrection(driftSec: number, expectedSec: number, wasCorrecting: boolean, cfg = SYNC): Correction {
  const off = Math.abs(driftSec);
  if (off > cfg.hardSeekSec) return { rate: 1, seekTo: expectedSec, correcting: false };
  const correcting = wasCorrecting ? off > cfg.settleSec : off > cfg.deadZoneSec;
  if (!correcting) return { rate: 1, correcting: false };
  const change = Math.min(cfg.maxRateChange, Math.max(-cfg.maxRateChange, -driftSec * cfg.gain));
  return { rate: 1 + change, correcting: true };
}

// Bump this whenever the sync logic changes, so measurements can be compared version by version.
//   v1: speed nudging (Step 3)
//   v2: + a learned jump lead for every jump            (overshot on fast jumps: worse)
//   v3: + jump lead only for spots not loaded yet       <- current (restored after v4)
//   v4: v3 without the lead                              (much worse when seeking to unloaded spots)
// Only compare versions measured with the same test routine (see README).
export const SYNC_VERSION = "v3";

// Is `sec` inside what the video has already downloaded?
export function isBuffered(ranges: { start: number; end: number }[], sec: number): boolean {
  return ranges.some((r) => sec >= r.start && sec <= r.end - 0.25);
}

// A jump to a spot that isn't loaded yet takes a moment (it has to download first), so it
// lands behind. SeekLead learns how long those jumps take on this device and aims that far
// ahead. Jumps within what's already loaded are near-instant and get no lead.
export class SeekLead {
  value: number;
  constructor(initialSec = 0.1, private maxSec = 1.0) { this.value = initialSec; }
  // Called once the video is moving again after a jump. driftSec < 0 means we landed behind.
  learn(driftSec: number) {
    if (Math.abs(driftSec) > 1.0) return; // something else happened (e.g. the room changed again)
    const ideal = this.value - driftSec;  // the lead that would have landed exactly
    this.value = Math.min(this.maxSec, Math.max(0, 0.6 * this.value + 0.4 * ideal));
  }
}

// ---- measuring ----

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

// What one viewer sends to the app every 30 seconds
export type SyncReport = {
  mode: SyncMode;
  errorsMs: number[];   // |our position - expected| while playing, every 250 ms
  steady: boolean[];    // false for samples within 2 s of a play/pause/seek or our own jump
  seeks: number;        // times we jumped to catch up after drifting (buffering, a slow tab...)
  followSeeks?: number; // times we jumped because the room changed (the host seeked, someone pressed play)
  leadMs?: number;      // the learned jump lead when this report was sent (speed nudging only)
  version?: string;     // SYNC_VERSION
  rateFixes: number;    // times we started a speed correction
  stalls: number;       // times the video stopped to buffer
  stallMs: number;      // total time spent buffering
  rttMs: number;        // best ping round trip
  uncertaintyMs: number; // how wrong our clock offset could be (rtt / 2)
};
