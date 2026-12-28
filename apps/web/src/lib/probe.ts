// ffprobe reads only the start (and sometimes end) of the file to find out what it is.
// We run it on a short-lived signed link, so the file never passes through our server.
import { spawn } from "node:child_process";
import { MAX_DURATION_SEC } from "./limits.ts";

export type ProbeInfo = { durationSec: number; width: number; height: number; hasAudio: boolean };
export type ProbeCheck = { ok: true; info: ProbeInfo } | { ok: false; reason: string };

const NOT_VIDEO = "This file isn't a video we can read. Try an MP4, MOV, MKV or WebM file.";

// Decide from ffprobe's JSON whether this is a usable video (pure, so it's easy to test)
export function checkProbe(json: unknown): ProbeCheck {
  const data = json as { streams?: Record<string, any>[]; format?: Record<string, any> };
  const streams = data?.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const format = String(data?.format?.format_name ?? "");
  // Still images show up as a "video" stream too, so rule them out by format
  if (!video || /(^|,)(image2|png_pipe|jpeg_pipe|webp_pipe|bmp_pipe|svg_pipe|tiff_pipe)(,|$)/.test(format))
    return { ok: false, reason: NOT_VIDEO };

  const durationSec = Number(data.format?.duration ?? video.duration);
  if (!(durationSec > 0)) return { ok: false, reason: NOT_VIDEO };
  if (durationSec > MAX_DURATION_SEC) return { ok: false, reason: "Videos can be at most 10 minutes long." };

  const width = Number(video.width), height = Number(video.height);
  if (!(width > 0 && height > 0)) return { ok: false, reason: NOT_VIDEO };

  return {
    ok: true,
    info: { durationSec, width, height, hasAudio: streams.some((s) => s.codec_type === "audio") },
  };
}

// Run ffprobe on a URL or file path. Gives up after 30 seconds.
export function runFfprobe(input: string, timeoutMs = 30_000): Promise<unknown> {
  const bin = process.env.FFPROBE_PATH || "ffprobe";
  return new Promise((resolve, reject) => {
    const proc = spawn(/* turbopackIgnore: true */ bin, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", input]);
    let out = "", err = "";
    const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    proc.on("error", (e) => { clearTimeout(timer); reject(e); });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve({ error: err || `ffprobe exited with ${code}` });
      try { resolve(JSON.parse(out)); } catch { resolve({ error: "unreadable ffprobe output" }); }
    });
  });
}

export async function probe(input: string): Promise<ProbeCheck> {
  return checkProbe(await runFfprobe(input));
}
