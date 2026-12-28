// Browser side of an upload: start it, send the parts straight to R2, finish it.
// If the connection drops for too long it pauses; picking the same file again resumes it,
// even after a page reload (we remember the upload in localStorage).
import { sendParts } from "./upload-engine.ts";

export type UploadMeta = { title: string; licenseNote: string; rightsConfirmed: boolean };
export type Stage = "starting" | "uploading" | "paused" | "finishing" | "done" | "error";
export type UploadOutcome =
  | { kind: "done"; videoId: string; status: string; error: string | null }
  | { kind: "paused"; videoId: string; error: string }
  | { kind: "error"; error: string };

const MAX_BYTES = 200 * 1024 * 1024;
const MAX_SECONDS = 600;

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  return { status: res.status, body: body as T };
}

// PUT one part with progress events (fetch can't report upload progress, XHR can)
function putPart(url: string, blob: Blob, onProgress: (loaded: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.timeout = 120_000;
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`R2 returned ${xhr.status}`)));
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.ontimeout = () => reject(new Error("Upload timed out"));
    xhr.send(blob);
  });
}

function waitUntilOnline(): Promise<void> {
  if (navigator.onLine) return Promise.resolve();
  return new Promise((resolve) => window.addEventListener("online", () => resolve(), { once: true }));
}

// Read the video's length in the browser, so a too-long file is caught before uploading.
// Some formats can't be read here; then the server's check decides.
export function readDuration(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (value?: number) => { URL.revokeObjectURL(url); resolve(value); };
    const timer = setTimeout(() => done(undefined), 5000);
    video.preload = "metadata";
    video.onloadedmetadata = () => { clearTimeout(timer); done(Number.isFinite(video.duration) ? video.duration : undefined); };
    video.onerror = () => { clearTimeout(timer); done(undefined); };
    video.src = url;
  });
}

// Quick checks before anything is sent
export async function precheck(file: File): Promise<string | null> {
  if (file.size === 0) return "That file is empty.";
  if (file.size > MAX_BYTES) return "Files can be at most 200 MB.";
  const seconds = await readDuration(file);
  if (seconds !== undefined && seconds > MAX_SECONDS) return "Videos can be at most 10 minutes long.";
  return null;
}

// Remembering unfinished uploads, keyed by the file's name, size and date
const memoryKey = (f: File) => `watchroom-upload:${f.name}:${f.size}:${f.lastModified}`;
const remember = (f: File, id: string) => { try { localStorage.setItem(memoryKey(f), id); } catch {} };
const forget = (f: File) => { try { localStorage.removeItem(memoryKey(f)); } catch {} };
const recall = (f: File) => { try { return localStorage.getItem(memoryKey(f)); } catch { return null; } };

type UploadState = { videoId: string; partSize: number; partCount: number; uploadedParts: number[] };

export async function runUpload(
  file: File,
  meta: UploadMeta,
  onStage: (stage: Stage, resumed: boolean) => void,
  onProgress: (fraction: number) => void
): Promise<UploadOutcome> {
  try {
    // 1. Resume an unfinished upload of this same file, or start a new one
    let state: UploadState | null = null;
    let resumed = false;
    const previousId = recall(file);
    if (previousId) {
      const prev = await api<UploadState & { status: string }>(`/api/uploads/${previousId}`).catch(() => null);
      if (prev?.body.status === "uploading") { state = prev.body; resumed = true; }
      else forget(file);
    }
    onStage("starting", resumed);
    if (!state) {
      const started = await api<UploadState>("/api/uploads", {
        method: "POST",
        body: JSON.stringify({
          ...meta,
          sizeBytes: file.size,
          durationSec: await readDuration(file),
          contentType: file.type || "application/octet-stream",
        }),
      });
      state = { ...started.body, uploadedParts: [] };
      remember(file, state.videoId);
    }
    const { videoId, partSize, partCount } = state;

    // 2. Send the parts R2 doesn't have yet (twice at most: once, then any it says are missing)
    let missing = Array.from({ length: partCount }, (_, i) => i + 1).filter((n) => !state!.uploadedParts.includes(n));
    for (let round = 0; round < 2; round++) {
      onStage("uploading", resumed);
      const partBytes = (n: number) => Math.min(partSize, file.size - (n - 1) * partSize);
      const inFlight = new Map<number, number>();
      let doneBytes = file.size - missing.reduce((sum, n) => sum + partBytes(n), 0);
      const report = () => onProgress((doneBytes + [...inFlight.values()].reduce((a, b) => a + b, 0)) / file.size);
      report();

      const sent = await sendParts({
        parts: missing,
        sendPart: async (n, progress) => {
          const { body } = await api<{ url: string }>(`/api/uploads/${videoId}/part-url`, {
            method: "POST",
            body: JSON.stringify({ partNumber: n }),
          });
          await putPart(body.url, file.slice((n - 1) * partSize, (n - 1) * partSize + partBytes(n)), progress);
        },
        onPartProgress: (n, loaded) => { inFlight.set(n, loaded); report(); },
        onPartDone: (n) => { inFlight.delete(n); doneBytes += partBytes(n); report(); },
        waitUntilOnline,
      });
      if (!sent.ok) {
        onStage("paused", resumed);
        return { kind: "paused", videoId, error: "The connection dropped. Your progress is saved." };
      }

      // 3. Ask the server to join the parts and check the video
      onStage("finishing", resumed);
      const finished = await api<{ status: string; error: string | null; missingParts?: number[] }>(
        `/api/uploads/${videoId}/complete`, { method: "POST" }
      );
      if (finished.status === 409 && finished.body.missingParts?.length) {
        missing = finished.body.missingParts;
        continue;
      }
      forget(file);
      onStage("done", resumed);
      return { kind: "done", videoId, status: finished.body.status, error: finished.body.error };
    }
    return { kind: "error", error: "Some parts didn't arrive. Pick the same file again to retry." };
  } catch (err) {
    onStage("error", false);
    return { kind: "error", error: err instanceof Error ? err.message : "Something went wrong." };
  }
}
