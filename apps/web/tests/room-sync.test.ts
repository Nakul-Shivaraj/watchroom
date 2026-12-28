import { describe, expect, it } from "vitest";
import { Clock, correctionFor, expectedPosition, sampleOffset, sampleRtt, type PlayState } from "@/lib/room-sync.ts";
import { cleanNickname, guestUid, signRoomToken } from "@/lib/rooms.ts";
import { createHmac } from "node:crypto";

const playing: PlayState = { videoId: "v", playing: true, position: 10, updatedAt: 1_000_000, version: 1 };

describe("expected position", () => {
  it("moves forward while playing", () => {
    expect(expectedPosition(playing, 1_002_500)).toBeCloseTo(12.5);
  });
  it("stays put while paused", () => {
    expect(expectedPosition({ ...playing, playing: false }, 1_009_000)).toBe(10);
  });
  it("never goes past the end or below zero", () => {
    expect(expectedPosition(playing, 1_100_000, 52)).toBe(52);
    expect(expectedPosition({ ...playing, position: 0 }, 900_000)).toBe(0);
  });
});

describe("clock offset (NTP-style)", () => {
  // Server clock is 5000 ms ahead; network takes 40 ms each way; server takes 2 ms
  const sample = { t0: 100, t1: 100 + 40 + 5000, t2: 100 + 42 + 5000, t3: 100 + 82 };

  it("finds the offset and the round trip", () => {
    expect(sampleOffset(sample)).toBe(5000);
    expect(sampleRtt(sample)).toBe(80);
  });

  it("trusts the ping with the shortest round trip", () => {
    const clock = new Clock(10, () => 0);
    // A slow ping where the way back took much longer than the way there: its offset is wrong
    clock.add({ t0: 0, t1: 5040, t2: 5042, t3: 600 });
    clock.add({ t0: 1000, t1: 6010, t2: 6011, t3: 1021 }); // quick and even: accurate
    expect(clock.offset()).toBe(5000);
    expect(clock.rtt()).toBe(20);
    expect(clock.serverNow()).toBe(5000);
  });

  it("only keeps the most recent pings", () => {
    const clock = new Clock(2, () => 0);
    clock.add({ t0: 0, t1: 100, t2: 100, t3: 0 });   // rtt 0, offset 100 (will be dropped)
    clock.add({ t0: 0, t1: 50, t2: 50, t3: 10 });   // rtt 10, offset 45
    clock.add({ t0: 0, t1: 60, t2: 60, t3: 20 });   // rtt 20, offset 50
    expect(clock.offset()).toBe(45); // the rtt-0 ping was dropped, so the best left is rtt 10
  });
});

describe("correction", () => {
  it("jumps when far off, leaves small drift alone", () => {
    expect(correctionFor(10, 12)).toEqual({ seekTo: 12 });
    expect(correctionFor(10, 10.3)).toBeNull();
  });
});

describe("room passes", () => {
  const key = "k".repeat(40);
  it("signs in the same format the Go server checks", () => {
    const t = signRoomToken({ r: "room", v: "vid", n: "Nakul", u: "u:1", c: true, exp: 123 }, key);
    const [payload, sig] = t.split(".");
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({ r: "room", v: "vid", n: "Nakul", u: "u:1", c: true, exp: 123 });
    expect(sig).toBe(createHmac("sha256", key).update(payload).digest("base64url"));
  });
  it("guests get a stable, scrambled id that doesn't reveal their secret", () => {
    const id = "abcdefghijklmnop1234";
    expect(guestUid(id, key)).toBe(guestUid(id, key));
    expect(guestUid(id, key)).not.toContain(id);
    expect(guestUid("short", key)).toBeNull();
  });
  it("cleans nicknames", () => {
    expect(cleanNickname("  Nakul   S \n")).toBe("Nakul S");
    expect(cleanNickname("")).toBeNull();
    expect(cleanNickname("x".repeat(31))).toBeNull();
  });
});
