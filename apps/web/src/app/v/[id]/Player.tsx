"use client";
// Watching on your own: the shared player, controlling the video directly.
import { useEffect, useRef, useState } from "react";
import PlayerShell from "@/components/player/PlayerShell.tsx";

export default function Player({ src, poster }: { src: string; poster: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const on = () => setPlaying(true), off = () => setPlaying(false);
    v.addEventListener("play", on);
    v.addEventListener("pause", off);
    v.addEventListener("ended", off);
    return () => { v.removeEventListener("play", on); v.removeEventListener("pause", off); v.removeEventListener("ended", off); };
  }, []);

  return (
    <PlayerShell
      videoRef={videoRef} src={src} poster={poster} playing={playing}
      onPlayPause={() => { const v = videoRef.current; if (!v) return; if (v.paused) void v.play(); else v.pause(); }}
      onSeek={(s) => { const v = videoRef.current; if (v) v.currentTime = s; }}
    />
  );
}
