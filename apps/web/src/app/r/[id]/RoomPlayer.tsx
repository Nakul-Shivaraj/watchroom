"use client";
// The room's video, with our own simple controls instead of the browser's. The room
// decides when to play, pause and seek, so the buttons send requests to the room
// instead of controlling the video directly.
import { useEffect, useRef, useState, type RefObject } from "react";
import type HlsType from "hls.js";
import { formatDuration } from "@/lib/format.ts";

type Props = {
  videoRef: RefObject<HTMLVideoElement | null>;
  src: string;
  poster: string;
  roomPlaying: boolean;
  canControl: boolean;
  needsTap: boolean;
  onTap: () => void;
  onPlayPause: () => void;
  onSeek: (seconds: number) => void;
};

export default function RoomPlayer(p: Props) {
  const hlsRef = useRef<HlsType | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const seekBar = useRef<HTMLInputElement>(null);
  const onSeekRef = useRef(p.onSeek);
  useEffect(() => { onSeekRef.current = p.onSeek; });
  const [levels, setLevels] = useState<number[]>([]);
  const [level, setLevel] = useState(-1);
  const [playingLevel, setPlayingLevel] = useState(-1);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    const video = p.videoRef.current;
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
          if (!d.fatal) return;
          if (d.type === Hls.ErrorTypes.NETWORK_ERROR) hls!.startLoad();
          else if (d.type === Hls.ErrorTypes.MEDIA_ERROR) hls!.recoverMediaError();
        });
        hls.loadSource(p.src);
        hls.attachMedia(video);
      } else {
        video.src = p.src; // Safari plays HLS by itself
      }
    })();
    const tick = () => setTime(video.currentTime);
    const meta = () => setDuration(video.duration || 0);
    video.addEventListener("timeupdate", tick);
    video.addEventListener("loadedmetadata", meta);
    return () => {
      cancelled = true;
      video.removeEventListener("timeupdate", tick);
      video.removeEventListener("loadedmetadata", meta);
      hls?.destroy();
      hlsRef.current = null;
    };
  }, [p.src, p.videoRef]);

  // Tell the room once the click or drag is released (or an arrow key moves it). The browser's
  // native "change" event fires exactly then. We read the position from the slider itself:
  // React state can lag a moment behind, which made a single click snap back.
  useEffect(() => {
    const el = seekBar.current;
    if (!el) return;
    const commit = () => {
      const seconds = Number(el.value);
      setTime(seconds); // show the new spot right away, before the video finishes jumping
      setDrag(null);
      onSeekRef.current(seconds);
    };
    el.addEventListener("change", commit);
    return () => el.removeEventListener("change", commit);
  }, []);

  const hint = p.canControl ? undefined : "Only the host can control playback";
  const label = (i: number) => `${levels[i]}p`;

  return (
    <div className="room-player" ref={box}>
      <video ref={p.videoRef} playsInline poster={p.poster} preload="metadata" muted={muted} />
      {p.needsTap && (
        <button type="button" className="tap-to-join" onClick={p.onTap}>
          Start watching with the room
        </button>
      )}
      <div className="controls">
        <button type="button" className="button" onClick={p.onPlayPause} disabled={!p.canControl} title={hint}>
          {p.roomPlaying ? "Pause" : "Play"}
        </button>
        <input
          ref={seekBar} type="range" aria-label="Seek" min={0} max={duration || 0} step={0.1}
          value={drag ?? time} disabled={!p.canControl || !duration} title={hint}
          onChange={(e) => setDrag(Number(e.target.value))} // while dragging: just move the bar
        />
        <span className="time">{formatDuration(drag ?? time)} / {formatDuration(duration)}</span>
        <button type="button" className="link-button" onClick={() => setMuted(!muted)}>
          {muted ? "Unmute" : "Mute"}
        </button>
        {levels.length > 1 && (
          <select aria-label="Quality" value={level} onChange={(e) => {
            const i = Number(e.target.value);
            setLevel(i);
            if (hlsRef.current) hlsRef.current.currentLevel = i;
          }}>
            <option value={-1}>Auto{level === -1 && playingLevel >= 0 ? ` (${label(playingLevel)})` : ""}</option>
            {levels.map((_, i) => <option key={i} value={i}>{label(i)}</option>)}
          </select>
        )}
        <button type="button" className="link-button" onClick={() => {
          if (document.fullscreenElement) void document.exitFullscreen();
          else void box.current?.requestFullscreen();
        }}>Full screen</button>
      </div>
    </div>
  );
}
