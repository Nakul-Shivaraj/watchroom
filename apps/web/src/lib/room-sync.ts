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
  serverNow() { return this.now() + this.offset(); }
}

// If we're further than this from where we should be, jump there.
// (Step 3 adds gentle speed changes for small drift.)
export const SEEK_THRESHOLD_SEC = 0.75;

export function correctionFor(localSec: number, expectedSec: number, threshold = SEEK_THRESHOLD_SEC)
  : { seekTo: number } | null {
  return Math.abs(localSec - expectedSec) > threshold ? { seekTo: expectedSec } : null;
}
