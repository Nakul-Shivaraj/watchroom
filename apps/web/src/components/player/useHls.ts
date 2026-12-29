"use client";
// Loads an HLS video with hls.js (Safari plays HLS by itself) and exposes the quality levels.
import { useEffect, useRef, useState, type RefObject } from "react";
import type HlsType from "hls.js";

export function useHls(videoRef: RefObject<HTMLVideoElement | null>, src: string) {
  const hlsRef = useRef<HlsType | null>(null);
  const [levels, setLevels] = useState<number[]>([]); // heights, e.g. [360, 720, 1080]
  const [level, setLevelState] = useState(-1);         // -1 = automatic
  const [playingLevel, setPlayingLevel] = useState(-1); // what's on screen right now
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
        hls.on(Hls.Events.MANIFEST_PARSED, (_e, d) => setLevels(d.levels.map((l) => l.height)));
        hls.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => setPlayingLevel(d.level));
        hls.on(Hls.Events.ERROR, (_e, d) => {
          if (!d.fatal) return; // hls.js retries small problems itself
          if (d.type === Hls.ErrorTypes.NETWORK_ERROR) hls!.startLoad();
          else if (d.type === Hls.ErrorTypes.MEDIA_ERROR) hls!.recoverMediaError();
          else setError("This video can't be played right now.");
        });
        hls.loadSource(src);
        hls.attachMedia(video);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = src;
      } else {
        setError("This browser can't play this video.");
      }
    })();
    return () => { cancelled = true; hls?.destroy(); hlsRef.current = null; };
  }, [src, videoRef]);

  function setLevel(i: number) {
    setLevelState(i);
    if (hlsRef.current) hlsRef.current.currentLevel = i;
  }

  return { levels, level, setLevel, playingLevel, error };
}
