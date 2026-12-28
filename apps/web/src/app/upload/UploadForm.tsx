"use client";
import { useEffect, useRef, useState } from "react";
import { precheck, runUpload, type Stage } from "@/lib/upload-browser.ts";

const STATUS_TEXT: Record<string, string> = {
  uploaded: "Checking the video…",
  queued: "Waiting for the transcoder…",
  transcoding: "Making the 360p, 720p and 1080p versions…",
  ready: "Ready to watch.",
  failed: "This video couldn't be processed.",
};

export default function UploadForm() {
  const [file, setFile] = useState<File | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [resumed, setResumed] = useState(false);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoStatus, setVideoStatus] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);

  // After the upload, check the transcode every 3 seconds until it's ready or failed
  useEffect(() => {
    if (!videoId || !videoStatus || videoStatus === "ready" || videoStatus === "failed") return;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/videos/${videoId}/status`, { cache: "no-store" }).catch(() => null);
      if (!res?.ok) return;
      const body = await res.json();
      setVideoStatus(body.status);
      setMessage(body.error);
    }, 3000);
    return () => clearInterval(timer);
  }, [videoId, videoStatus]);

  async function start(e?: React.FormEvent) {
    e?.preventDefault();
    if (!file || !form.current) return;
    const data = new FormData(form.current);
    setMessage(null);

    const problem = await precheck(file);
    if (problem) return setMessage(problem);

    const outcome = await runUpload(
      file,
      {
        title: String(data.get("title") || ""),
        licenseNote: String(data.get("licenseNote") || ""),
        rightsConfirmed: data.get("rights") === "on",
      },
      (s, r) => { setStage(s); setResumed(r); },
      setProgress
    );
    if (outcome.kind === "error") return setMessage(outcome.error);
    setVideoId(outcome.videoId);
    if (outcome.kind === "paused") return setMessage(outcome.error);
    setVideoStatus(outcome.status);
    setMessage(outcome.error);
  }

  const busy = stage === "starting" || stage === "uploading" || stage === "finishing";
  const percent = Math.round(progress * 100);

  return (
    <form ref={form} onSubmit={start} className="form">
      <label>
        Title
        <input name="title" required maxLength={120} disabled={busy} />
      </label>
      <label>
        License note
        <input name="licenseNote" required maxLength={300} disabled={busy}
          placeholder="Big Buck Bunny, Blender Foundation, CC BY 3.0" />
      </label>
      <label>
        Video file (up to 200 MB and 10 minutes)
        <input type="file" accept="video/*" required disabled={busy}
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); setStage(null); setVideoStatus(null); setMessage(null); }} />
      </label>
      <label className="check">
        <input type="checkbox" name="rights" required disabled={busy} />
        I made this video, or its license allows sharing it.
      </label>

      {stage && stage !== "error" && !videoStatus && (
        <div className="meter" aria-live="polite">
          <div className="meter-track" role="progressbar" aria-label="Upload progress"
            aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="meter-fill" style={{ width: `${percent}%` }} />
          </div>
          <p className="note">
            {stage === "starting" && "Starting…"}
            {stage === "uploading" && `${resumed ? "Resuming. " : ""}Uploaded ${percent}%`}
            {stage === "paused" && `Paused at ${percent}%`}
            {stage === "finishing" && "Checking the video…"}
          </p>
        </div>
      )}

      {videoStatus && (
        <p className="note" aria-live="polite">
          <strong>{STATUS_TEXT[videoStatus] ?? videoStatus}</strong>
          {videoStatus === "ready" && <> <a href="/">See your videos</a></>}
        </p>
      )}
      {message && <p className={videoStatus === "ready" ? "note" : "error"} role="alert">{message}</p>}

      <div>
        {stage === "paused" ? (
          <button className="button" type="button" onClick={() => start()}>Resume upload</button>
        ) : (
          <button className="button" type="submit" disabled={busy || !file}>
            {busy ? "Uploading…" : "Upload"}
          </button>
        )}
      </div>
      <p className="note">
        If an upload stops, pick the same file again and it continues where it left off.
      </p>
    </form>
  );
}
