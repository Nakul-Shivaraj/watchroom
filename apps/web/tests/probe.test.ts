// Runs the real ffprobe on small generated files. Needs ffmpeg + ffprobe installed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkProbe, probe } from "@/lib/probe.ts";

const dir = mkdtempSync(path.join(tmpdir(), "probe-test-"));
const file = (name: string) => path.join(dir, name);
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-y", "-v", "error", ...args]);

beforeAll(() => {
  // a normal 5-second clip with sound
  ffmpeg("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=5", "-f", "lavfi", "-i", "sine=duration=5",
    "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", file("ok.mp4"));
  // a 10 min 1 s clip (tiny and 1 frame a second, so it's quick to make)
  ffmpeg("-f", "lavfi", "-i", "color=size=64x64:rate=1:duration=601", "-c:v", "libx264", "-preset", "ultrafast", file("long.mp4"));
  // a still image and a text file pretending to be a video
  ffmpeg("-f", "lavfi", "-i", "testsrc2=size=320x240", "-frames:v", "1", file("photo.png"));
  writeFileSync(file("notes.mp4"), "this is not a video");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("ffprobe check", () => {
  it("accepts a normal video and reads its size and length", async () => {
    const result = await probe(file("ok.mp4"));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.info).toMatchObject({ width: 640, height: 360, hasAudio: true });
      expect(result.info.durationSec).toBeCloseTo(5, 0);
    }
  });

  it("rejects a video over 10 minutes", async () => {
    expect(await probe(file("long.mp4"))).toEqual({ ok: false, reason: "Videos can be at most 10 minutes long." });
  });

  it("rejects a still image", async () => {
    expect((await probe(file("photo.png"))).ok).toBe(false);
  });

  it("rejects a file that isn't a video, even with a .mp4 name", async () => {
    expect((await probe(file("notes.mp4"))).ok).toBe(false);
  });

  it("rejects a missing file instead of crashing", async () => {
    expect((await probe(file("nope.mp4"))).ok).toBe(false);
  });

  it("ignores cover art when looking for the video", () => {
    const audioWithCover = {
      format: { format_name: "mp3", duration: "180" },
      streams: [{ codec_type: "audio" }, { codec_type: "video", width: 500, height: 500, disposition: { attached_pic: 1 } }],
    };
    expect(checkProbe(audioWithCover).ok).toBe(false);
  });
});
