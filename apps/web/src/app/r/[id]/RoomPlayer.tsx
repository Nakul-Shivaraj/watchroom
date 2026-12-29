"use client";
// The room's video. The room decides when to play, pause and seek, so the controls send
// requests to the room instead of controlling the video directly.
import type { ReactNode, RefObject } from "react";
import PlayerShell from "@/components/player/PlayerShell.tsx";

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
  children?: ReactNode; // reactions layer
};

export default function RoomPlayer(p: Props) {
  return (
    <PlayerShell
      videoRef={p.videoRef} src={p.src} poster={p.poster}
      playing={p.roomPlaying} canControl={p.canControl} lockedHint="The host controls playback"
      onPlayPause={p.onPlayPause} onSeek={p.onSeek}
    >
      {p.children}
      {p.needsTap && (
        <button type="button" className="tap-to-join" onClick={p.onTap}>
          Start watching with the room
        </button>
      )}
    </PlayerShell>
  );
}
