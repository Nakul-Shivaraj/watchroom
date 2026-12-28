import { describe, expect, it } from "vitest";
import { backoffMs, sendParts } from "@/lib/upload-engine.ts";

const noSleep = async () => {};

describe("sending parts", () => {
  it("sends every part once", async () => {
    const sent: number[] = [];
    const result = await sendParts({ parts: [1, 2, 3, 4, 5], sendPart: async (n) => { sent.push(n); }, sleep: noSleep });
    expect(result).toEqual({ ok: true });
    expect(sent.sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("never has more than 3 parts in flight", async () => {
    let inFlight = 0, most = 0;
    await sendParts({
      parts: [1, 2, 3, 4, 5, 6, 7],
      sendPart: async () => {
        most = Math.max(most, ++inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
      },
      sleep: noSleep,
    });
    expect(most).toBe(3);
  });

  it("retries a part that fails a couple of times (a short network blip)", async () => {
    const tries: Record<number, number> = {};
    const waits: number[] = [];
    const result = await sendParts({
      parts: [1, 2],
      sendPart: async (n) => {
        tries[n] = (tries[n] ?? 0) + 1;
        if (n === 2 && tries[n] <= 2) throw new Error("network error");
      },
      sleep: async (ms) => { waits.push(ms); },
    });
    expect(result).toEqual({ ok: true });
    expect(tries[2]).toBe(3);
    expect(waits).toEqual([1000, 2000]);
  });

  it("waits for the connection to come back before retrying", async () => {
    let online = false, checks = 0;
    const result = await sendParts({
      parts: [1],
      sendPart: async () => { if (!online) throw new Error("offline"); },
      waitUntilOnline: async () => { checks++; online = true; },
      sleep: noSleep,
    });
    expect(result.ok).toBe(true);
    expect(checks).toBe(1);
  });

  it("gives up after too many tries and reports what's left, so it can be resumed", async () => {
    const result = await sendParts({
      parts: [1, 2, 3, 4],
      concurrency: 1,
      maxAttempts: 3,
      sendPart: async (n) => { if (n === 2) throw new Error("connection lost"); },
      sleep: noSleep,
    });
    expect(result).toEqual({ ok: false, remainingParts: [2, 3, 4], error: "connection lost" });
  });

  it("resuming only sends the parts that are still missing", async () => {
    const sent: number[] = [];
    // R2 already has parts 1, 2 and 4
    await sendParts({ parts: [3, 5], sendPart: async (n) => { sent.push(n); }, sleep: noSleep });
    expect(sent.sort()).toEqual([3, 5]);
  });

  it("backs off 1, 2, 4, 8 seconds, then stays at 15", () => {
    expect([1, 2, 3, 4, 5, 6].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
  });
});
