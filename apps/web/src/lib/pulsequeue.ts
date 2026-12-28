// Talks to PulseQueue's HTTP API.
const baseUrl = () => (process.env.PULSEQUEUE_URL || "http://localhost:3000").replace(/\/$/, "");

export type PulseJob = {
  id: number;
  status: string;            // queued | processing | retrying | done | dead | failed
  attempts: number;
  result: any;
  error: string | null;
  duplicate?: boolean;
};

// Same video id -> same key, so a double-click or retry never transcodes twice
export const idempotencyKeyFor = (videoId: string) => `transcode-${videoId}`;

export async function submitTranscode(videoId: string, sourceKey: string): Promise<PulseJob> {
  const res = await fetch(`${baseUrl()}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKeyFor(videoId) },
    body: JSON.stringify({ type: "transcode", payload: { videoId, sourceKey } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`PulseQueue returned ${res.status}`);
  return res.json();
}

export async function getJob(jobId: string | number): Promise<PulseJob> {
  const res = await fetch(`${baseUrl()}/jobs/${jobId}`, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
  if (!res.ok) throw new Error(`PulseQueue returned ${res.status}`);
  return res.json();
}

// PulseQueue's job states -> the states the uploader sees
export function videoStatusFor(jobStatus: string): "queued" | "transcoding" | "ready" | "failed" {
  switch (jobStatus) {
    case "queued": return "queued";
    case "processing":
    case "retrying": return "transcoding";
    case "done": return "ready";
    default: return "failed"; // dead, failed, or anything unexpected
  }
}
