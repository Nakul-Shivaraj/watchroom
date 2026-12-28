"use client";
// hls.js reads the master playlist, then picks a quality based on your connection
// and switches between them as it changes. Safari can play HLS by itself.
import { useEffect, useRef, useState } from "react";
import type HlsType from "hls.js";

type Level = { height: number };

export default function Player({ src, poster }: { src: string; poster: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<HlsType | null>(null);
  const [levels, setLevels] = useState<Level[]>([]);
  const [playing, setPlaying] = useState(-1); // the quality on screen right now
  const [choice, setChoice] = useState(-1);   // -1 = automatic
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let hls: HlsType | undefined;
    let cancelled = false;

    (async () => {
      const { default: Hls } = await import("hls.js");
      if (cancelled) return;
      if (Hls.isSupported()) {
        hls = new Hls();
        hlsRef.current = hls;
        hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => setLevels(data.levels.map((l) => ({ height: l.height }))));
        hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => setPlaying(data.level));
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return; // hls.js retries small problems by itself
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls!.startLoad();
          else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls!.recoverMediaError();
          else setError("This video can't be played right now.");
        });
        hls.loadSource(src);
        hls.attachMedia(video);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = src; // Safari
      } else {
        setError("This browser can't play this video.");
      }
    })();

    return () => {
      cancelled = true;
      hls?.destroy();
      hlsRef.current = null;
    };
  }, [src]);

  function pickQuality(index: number) {
    setChoice(index);
    if (hlsRef.current) hlsRef.current.currentLevel = index; // -1 goes back to automatic
  }

  const label = (i: number) => (levels[i] ? `${levels[i].height}p` : "");

  return (
    <div className="player">
      <video ref={videoRef} controls playsInline poster={poster} preload="metadata" />
      {error && <p className="error" role="alert">{error}</p>}
      {levels.length > 1 && (
        <label className="quality">
          Quality
          <select value={choice} onChange={(e) => pickQuality(Number(e.target.value))}>
            <option value={-1}>Auto{playing >= 0 && choice === -1 ? ` (${label(playing)})` : ""}</option>
            {levels.map((_, i) => (
              <option key={i} value={i}>{label(i)}</option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
