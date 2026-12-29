"use client";
// The video player used on both the watch page and in rooms: the video, controls floating
// over it (hidden while playing until you move the mouse), and room for extra layers
// (reactions, "start watching") passed as children.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { formatDuration } from "@/lib/format.ts";
import { useHls } from "./useHls.ts";
import QualityMenu from "./QualityMenu.tsx";
import {
  ExitFullscreenIcon, FullscreenIcon, LockIcon, MutedIcon, PauseIcon, PlayIcon, VolumeIcon,
} from "./icons.tsx";

type Props = {
  videoRef: RefObject<HTMLVideoElement | null>;
  src: string;
  poster: string;
  playing: boolean;            // what the play button shows
  canControl?: boolean;        // false in a room when only the host controls playback
  lockedHint?: string;
  onPlayPause: () => void;
  onSeek: (seconds: number) => void;
  children?: ReactNode;
};

export default function PlayerShell({
  videoRef, src, poster, playing, canControl = true, lockedHint, onPlayPause, onSeek, children,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const seekBar = useRef<HTMLInputElement>(null);
  const onSeekRef = useRef(onSeek);
  useEffect(() => { onSeekRef.current = onSeek; });
  const { levels, level, setLevel, playingLevel, error } = useHls(videoRef, src);

  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loaded, setLoaded] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [full, setFull] = useState(false);
  const [active, setActive] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Follow the video: time, length, how much is downloaded, volume
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const loadedEnd = () => {
      for (let i = 0; i < v.buffered.length; i++)
        if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) >= v.currentTime) return v.buffered.end(i);
      return v.currentTime;
    };
    const onTime = () => { setTime(v.currentTime); setLoaded(loadedEnd()); };
    const onMeta = () => setDuration(Number.isFinite(v.duration) ? v.duration : 0);
    const onVolume = () => { setMuted(v.muted); setVolume(v.volume); };
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("progress", onTime);
    v.addEventListener("loadedmetadata", onMeta);
    v.addEventListener("durationchange", onMeta);
    v.addEventListener("volumechange", onVolume);
    return () => {
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("progress", onTime);
      v.removeEventListener("loadedmetadata", onMeta);
      v.removeEventListener("durationchange", onMeta);
      v.removeEventListener("volumechange", onVolume);
    };
  }, [videoRef]);

  // Seeking: report the new spot once the click/drag is released or an arrow key moves it.
  // The native "change" event fires exactly then, and we read the value from the slider itself
  // (React state can lag a moment behind, which once made single clicks snap back).
  useEffect(() => {
    const el = seekBar.current;
    if (!el) return;
    const commit = () => {
      const seconds = Number(el.value);
      setTime(seconds);
      setDrag(null);
      onSeekRef.current(seconds);
    };
    el.addEventListener("change", commit);
    return () => el.removeEventListener("change", commit);
  }, []);

  useEffect(() => {
    const onFull = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", onFull);
    return () => document.removeEventListener("fullscreenchange", onFull);
  }, []);

  // Controls fade out 2.5 s after the mouse stops moving, while playing
  function wake() {
    setActive(true);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setActive(false), 2500);
  }
  useEffect(() => () => clearTimeout(idleTimer.current), []);
  const showControls = active || !playing || drag !== null || menuOpen;

  const shownTime = drag ?? time;
  const pct = (v: number) => (duration ? `${Math.min(100, (v / duration) * 100)}%` : "0%");
  const seekStyle = { "--played": pct(shownTime), "--loaded": pct(Math.max(loaded, shownTime)) } as CSSProperties;

  return (
    <div
      ref={box} className="player" data-controls={showControls ? "shown" : "hidden"}
      onPointerMove={wake} onPointerDown={wake} onKeyDown={wake}
    >
      <video
        ref={videoRef} playsInline poster={poster} preload="metadata"
        onClick={() => { if (canControl) onPlayPause(); }}
      />

      {!playing && canControl && (
        <button type="button" className="big-play" onClick={onPlayPause} aria-label="Play">
          <PlayIcon />
        </button>
      )}

      {children}

      <div className="player-chrome">
        <input
          ref={seekBar} className="seek" type="range" aria-label="Seek" style={seekStyle}
          min={0} max={duration || 0} step={0.1} value={shownTime}
          disabled={!canControl || !duration} title={canControl ? undefined : lockedHint}
          onChange={(e) => setDrag(Number(e.target.value))} // while dragging: just move the bar
        />
        <div className="player-bar">
          <button type="button" className="icon-button" onClick={onPlayPause} disabled={!canControl}
            aria-label={playing ? "Pause" : "Play"} title={canControl ? undefined : lockedHint}>
            {playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <div className="volume">
            <button type="button" className="icon-button" aria-label={muted ? "Unmute" : "Mute"}
              onClick={() => { const v = videoRef.current; if (v) v.muted = !v.muted; }}>
              {muted || volume === 0 ? <MutedIcon /> : <VolumeIcon />}
            </button>
            <input
              className="volume-range" type="range" aria-label="Volume" min={0} max={1} step={0.05}
              value={muted ? 0 : volume} style={{ "--played": `${(muted ? 0 : volume) * 100}%` } as CSSProperties}
              onChange={(e) => { const v = videoRef.current; if (v) { v.volume = Number(e.target.value); v.muted = v.volume === 0; } }}
            />
          </div>
          <span className="time">{formatDuration(shownTime)}<span className="time-total"> / {formatDuration(duration)}</span></span>
          {!canControl && lockedHint && (
            <span className="locked"><LockIcon />{lockedHint}</span>
          )}
          <span className="bar-gap" />
          <QualityMenu levels={levels} level={level} playingLevel={playingLevel} onChange={setLevel} onOpenChange={setMenuOpen} />
          <button type="button" className="icon-button" aria-label={full ? "Exit full screen" : "Full screen"}
            onClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); else void box.current?.requestFullscreen(); }}>
            {full ? <ExitFullscreenIcon /> : <FullscreenIcon />}
          </button>
        </div>
      </div>
      {error && <p className="player-error" role="alert">{error}</p>}
    </div>
  );
}
