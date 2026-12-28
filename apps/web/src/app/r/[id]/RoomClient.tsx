"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { RoomConnection, type ConnStatus, type Member, type RoomInfo } from "@/lib/room-connection.ts";
import { correctionFor, expectedPosition, type PlayState } from "@/lib/room-sync.ts";
import { formatDuration } from "@/lib/format.ts";
import RoomPlayer from "./RoomPlayer.tsx";

type Props = { roomId: string; src: string; poster: string; title: string; licenseNote: string; loggedInName: string | null };

const STATUS_TEXT: Partial<Record<ConnStatus, string>> = {
  connecting: "Joining the room…",
  waking: "Waking up the room server. Free hosting sleeps when nobody's using it, so this can take up to a minute…",
  reconnecting: "Connection lost. Reconnecting…",
};

// A random id that stays in this browser, so a guest keeps their spot when they reconnect
function guestId(): string {
  try {
    let id = localStorage.getItem("watchroom-guest-id");
    if (!id) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("watchroom-guest-id", id);
    }
    return id;
  } catch {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  }
}

export default function RoomClient(props: Props) {
  const [name, setName] = useState<string | null>(props.loggedInName);
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [me, setMe] = useState<Member | null>(null);
  const [info, setInfo] = useState<RoomInfo>({ hostUid: "", controlMode: "host", members: [] });
  const [roomPlaying, setRoomPlaying] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const conn = useRef<RoomConnection | null>(null);
  const state = useRef<PlayState | null>(null);       // what we're following (may be our own optimistic guess)
  const confirmed = useRef<PlayState | null>(null);   // the last state the server actually sent

  // Bring the video in line with the room: right position, playing or paused
  const apply = useCallback(() => {
    const v = videoRef.current, st = state.current, c = conn.current;
    if (!v || !st || !c?.clock.ready || v.readyState < 1) return;
    const duration = Number.isFinite(v.duration) ? v.duration : Infinity;
    const expected = expectedPosition(st, c.clock.serverNow(), duration);
    const fix = correctionFor(v.currentTime, expected);
    if (fix) v.currentTime = fix.seekTo;
    const atEnd = expected >= duration - 0.1;
    if (st.playing && v.paused && !atEnd) {
      v.play().catch((err) => { if (err.name === "NotAllowedError") setNeedsTap(true); });
    } else if ((!st.playing || atEnd) && !v.paused) {
      v.pause();
    }
  }, []);

  const follow = useCallback((s: PlayState) => {
    state.current = s;
    setRoomPlaying(s.playing);
    apply();
  }, [apply]);

  // Load the guest's saved nickname
  useEffect(() => {
    if (!name) {
      try { const saved = localStorage.getItem("watchroom-nickname"); if (saved) setName(saved); } catch {}
    }
  }, [name]);

  // Connect once we have a name
  useEffect(() => {
    if (!name) return;
    const c = new RoomConnection(props.roomId, name, guestId(), {
      status: (s, detail) => { setStatus(s); setStatusDetail(detail ?? null); },
      welcome: (you, s) => { setMe(you); confirmed.current = s; follow(s); },
      state: (s, by, action) => {
        if (confirmed.current && s.version <= confirmed.current.version) return; // old news
        confirmed.current = s;
        follow(s);
        const verb = action === "play" ? "pressed play" : action === "pause" ? "paused" : "jumped";
        setNotice(`${by} ${verb} at ${formatDuration(s.position)}`);
      },
      room: (r) => setInfo(r),
      error: (message) => {
        setNotice(message);
        if (confirmed.current) follow(confirmed.current); // undo our optimistic guess
      },
    });
    conn.current = c;
    c.start();
    const timer = setInterval(apply, 1000); // keep checking we haven't drifted
    return () => { clearInterval(timer); c.stop(); conn.current = null; };
  }, [name, props.roomId, apply, follow]);

  // Re-apply once the video knows its length (late joiners jump to the right spot)
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.addEventListener("loadedmetadata", apply);
    return () => v.removeEventListener("loadedmetadata", apply);
  }, [apply]);

  const isHost = !!me && me.uid === info.hostUid;
  const canControl = isHost || info.controlMode === "all";

  // Our own request: show it right away, and send it to the room
  function request(type: "play" | "pause" | "seek", position: number) {
    const c = conn.current, st = state.current;
    if (!c || !st) return;
    c.send({ type, position });
    follow({ ...st, playing: type === "seek" ? st.playing : type === "play", position, updatedAt: c.clock.serverNow() });
  }

  function playPause() {
    const v = videoRef.current;
    if (!v) return;
    if (roomPlaying) request("pause", v.currentTime);
    else { setNeedsTap(false); request("play", v.currentTime); }
  }

  // Tell the room when the video ends, so everyone stops at the end together
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const ended = () => { if (canControl && state.current?.playing) request("pause", v.duration); };
    v.addEventListener("ended", ended);
    return () => v.removeEventListener("ended", ended);
  });

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the address bar still has the link */ }
  }

  if (!name) {
    return (
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        const n = String(new FormData(e.currentTarget).get("nickname") || "").trim().slice(0, 30);
        if (!n) return;
        try { localStorage.setItem("watchroom-nickname", n); } catch {}
        setName(n);
      }}>
        <h1>{props.title}</h1>
        <p className="lede">You&apos;ve been invited to watch together. Pick a name so the others know who you are.</p>
        <label>Nickname<input name="nickname" required maxLength={30} autoFocus /></label>
        <div><button className="button" type="submit">Join the room</button></div>
      </form>
    );
  }

  if (status === "full" || status === "replaced" || status === "failed") {
    return (
      <div>
        <h1>{props.title}</h1>
        <p className="error">{statusDetail}</p>
        {status !== "full" && <button className="button" type="button" onClick={() => window.location.reload()}>Try again</button>}
      </div>
    );
  }

  return (
    <div className="room">
      <div className="room-main">
        <RoomPlayer
          videoRef={videoRef} src={props.src} poster={props.poster}
          roomPlaying={roomPlaying} canControl={canControl} needsTap={needsTap}
          onTap={() => { setNeedsTap(false); apply(); }}
          onPlayPause={playPause}
          onSeek={(s) => request("seek", s)}
        />
        {STATUS_TEXT[status] && <p className="note" aria-live="polite">{STATUS_TEXT[status]}</p>}
        {notice && <p className="note" aria-live="polite">{notice}</p>}
        <h1>{props.title}</h1>
        <p className="note">License: {props.licenseNote}</p>
      </div>

      <aside className="room-side">
        <h2>In the room</h2>
        <ul className="people">
          {info.members.map((m) => (
            <li key={m.uid}>
              <span>{m.name}{m.uid === me?.uid ? " (you)" : ""}</span>
              {m.isHost ? (
                <span className="badge">Host</span>
              ) : isHost ? (
                <button type="button" className="link-button" onClick={() => conn.current?.send({ type: "makeHost", uid: m.uid })}>
                  Make host
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {isHost && (
          <label className="check">
            <input type="checkbox" checked={info.controlMode === "all"}
              onChange={(e) => conn.current?.send({ type: "setControl", mode: e.target.checked ? "all" : "host" })} />
            Let everyone play, pause and seek
          </label>
        )}
        {!canControl && <p className="note">The host controls playback.</p>}
        <button type="button" className="button" onClick={copyInvite}>{copied ? "Link copied" : "Copy invite link"}</button>
        <p className="note">Up to 5 people. Anyone with the link can join.</p>
      </aside>
    </div>
  );
}
