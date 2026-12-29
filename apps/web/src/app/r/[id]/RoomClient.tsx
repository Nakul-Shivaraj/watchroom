"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { RoomConnection, type ConnStatus, type Member, type RoomInfo } from "@/lib/room-connection.ts";
import {
  SYNC_VERSION, SeekLead, correctionFor, isBuffered, expectedPosition, percentile, rateCorrection, type PlayState, type SyncMode, type SyncReport,
} from "@/lib/room-sync.ts";
import { formatDuration } from "@/lib/format.ts";
import RoomPlayer from "./RoomPlayer.tsx";
import PeerAudio from "./PeerAudio.tsx";
import { REACTIONS, VoiceMesh, watchSpeaking, type PeerState } from "@/lib/voice.ts";

type Floating = { id: number; emoji: string; name: string; left: number };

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

const fmtMs = (v: number) => (Number.isFinite(v) ? `${Math.round(v)} ms` : "n/a");

export default function RoomClient(props: Props) {
  const [name, setName] = useState<string | null>(props.loggedInName);
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [me, setMe] = useState<Member | null>(null);
  const [info, setInfo] = useState<RoomInfo>({ hostUid: "", controlMode: "host", members: [] });
  const [roomPlaying, setRoomPlaying] = useState(false);
  const [needsTap, setNeedsTapState] = useState(false);
  const waitingForTap = useRef(false); // the browser blocked autoplay: wait for a click instead of retrying
  const setNeedsTap = useCallback((v: boolean) => { waitingForTap.current = v; setNeedsTapState(v); }, []);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [showStats, setShowStats] = useState(false);

  // Voice
  const voice = useRef<VoiceMesh | null>(null);
  const [inVoice, setInVoice] = useState(false);
  const [muted, setMuted] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [peers, setPeers] = useState<Map<string, PeerState>>(new Map());
  const [speaking, setSpeaking] = useState<Set<string>>(new Set());
  const [hasTurn, setHasTurn] = useState(true);
  const stopLocalMeter = useRef<(() => void) | null>(null);
  const meRef = useRef<Member | null>(null);
  const infoRef = useRef<RoomInfo>({ hostUid: "", controlMode: "host", members: [] });

  // Reactions floating over the video
  const [floating, setFloating] = useState<Floating[]>([]);
  const nextFloat = useRef(0);
  const [live, setLive] = useState({ driftMs: 0, rate: 1, rttMs: NaN, uncertaintyMs: NaN, p50: NaN, p95: NaN, leadMs: 0 });

  // Which correction method runs. Add ?sync=seek to the room link to use the old Step 2 method,
  // so the two can be compared with real numbers.
  const mode = useRef<SyncMode>("rate");
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("sync") === "seek") mode.current = "seek";
  }, []);

  // Measurements since the last report, plus this session's totals for the stats panel
  const m = useRef({
    errors: [] as number[], steady: [] as boolean[], seeks: 0, followSeeks: 0, rateFixes: 0, stalls: 0, stallMs: 0,
    stallStart: 0, settleUntil: 0, roomChangedAt: -1e9, correcting: false, session: [] as number[],
    lead: new SeekLead(), landing: false,
  });

  const videoRef = useRef<HTMLVideoElement>(null);
  const conn = useRef<RoomConnection | null>(null);
  const state = useRef<PlayState | null>(null);       // what we're following (may be our own optimistic guess)
  const confirmed = useRef<PlayState | null>(null);   // the last state the server actually sent

  // Bring the video in line with the room. Runs every 250 ms and whenever the room changes.
  // `sample` is true on the timer ticks, which is when we also record how far off we are.
  const apply = useCallback((sample = false) => {
    const v = videoRef.current, st = state.current, c = conn.current, mm = m.current;
    if (!v || !st || !c?.clock.ready || v.readyState < 1) return;
    const duration = Number.isFinite(v.duration) ? v.duration : Infinity;
    const expected = expectedPosition(st, c.clock.serverNow(), duration);
    const drift = v.currentTime - expected; // positive = we're ahead
    const now = performance.now();
    const useLead = mode.current === "rate"; // the Step 2 baseline stays exactly as it was

    // Jump to where we should be, and count why (following a room change, or catching up).
    // If the spot isn't loaded yet, aim ahead by the learned lead, since loading takes a moment.
    const jump = (target: number) => {
      const ranges = Array.from({ length: v.buffered.length }, (_, i) => ({ start: v.buffered.start(i), end: v.buffered.end(i) }));
      const lead = useLead && !isBuffered(ranges, target) ? mm.lead.value : 0;
      v.currentTime = Math.min(target + lead, duration);
      mm.landing = lead > 0; // only learn from the jumps that used the lead
      mm.settleUntil = now + 2000;
      if (now - mm.roomChangedAt < 2000) mm.followSeeks++; else mm.seeks++;
    };

    // Paused (or the video is over): stop, and sit on the right frame
    if (!st.playing || expected >= duration - 0.1) {
      if (v.playbackRate !== 1) v.playbackRate = 1;
      mm.correcting = false;
      if (!v.paused) v.pause();
      if (Math.abs(drift) > 0.1) v.currentTime = expected;
      return;
    }

    // Should be playing but isn't yet: jump to the right spot and start
    if (v.paused) {
      if (waitingForTap.current) return;
      if (Math.abs(drift) > 0.1) jump(expected);
      mm.settleUntil = now + 2000;
      v.play().catch((err) => { if (err.name === "NotAllowedError") setNeedsTap(true); });
      return;
    }

    // Buffering or mid-jump: nothing to correct until the video moves again.
    // (Our policy: everyone else keeps playing; we catch up afterwards.)
    if (v.seeking || v.readyState < 3) return;

    // First moment after a jump where the video is moving: see how close we landed, and learn
    if (mm.landing) { mm.lead.learn(drift); mm.landing = false; }

    if (mode.current === "seek") {
      const fix = correctionFor(v.currentTime, expected);
      if (fix) jump(fix.seekTo);
    } else {
      const fix = rateCorrection(drift, expected, mm.correcting);
      if (fix.correcting && !mm.correcting) mm.rateFixes++;
      mm.correcting = fix.correcting;
      if (Math.abs(v.playbackRate - fix.rate) > 0.001) v.playbackRate = fix.rate;
      if (fix.seekTo !== undefined) jump(fix.seekTo);
    }

    if (sample) {
      const errMs = Math.round(Math.abs(drift) * 1000);
      mm.errors.push(errMs);
      mm.steady.push(now > mm.settleUntil);
      mm.session.push(errMs);
      if (mm.session.length > 4800) mm.session.shift(); // keep the last 20 minutes
    }
  }, [setNeedsTap]);

  const follow = useCallback((s: PlayState) => {
    state.current = s;
    m.current.settleUntil = performance.now() + 2000; // the room just changed: give it 2 s to settle
    m.current.roomChangedAt = performance.now();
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
      welcome: (you, s) => {
        setMe(you); meRef.current = you; confirmed.current = s; follow(s);
        // Reconnected while in voice: tell the room we're still here
        if (voice.current?.active) c.send({ type: "voice", on: true, muted: mutedRef.current });
      },
      state: (s, by, action) => {
        if (confirmed.current && s.version <= confirmed.current.version) return; // old news
        confirmed.current = s;
        follow(s);
        const verb = action === "play" ? "pressed play" : action === "pause" ? "paused" : "jumped";
        setNotice(`${by} ${verb} at ${formatDuration(s.position)}`);
      },
      room: (r) => {
        setInfo(r); infoRef.current = r;
        syncVoice(r);
      },
      signal: (from, data) => { void voice.current?.handleSignal(from, data); },
      reaction: (_from, who, emoji) => {
        const id = nextFloat.current++;
        setFloating((f) => [...f.slice(-20), { id, emoji, name: who, left: 10 + Math.random() * 80 }]);
        setTimeout(() => setFloating((f) => f.filter((x) => x.id !== id)), 2600);
      },
      error: (message) => {
        setNotice(message);
        if (confirmed.current) follow(confirmed.current); // undo our optimistic guess
      },
    });
    conn.current = c;
    c.start();
    const timer = setInterval(() => apply(true), 250); // keep checking we haven't drifted

    // Every 30 s (and when leaving the page), send what we measured to the web app
    const report = (leaving = false) => {
      const mm = m.current, token = c.token();
      if (!token || mm.errors.length === 0) return;
      const body: SyncReport = {
        mode: mode.current, errorsMs: mm.errors.splice(0), steady: mm.steady.splice(0),
        seeks: mm.seeks, followSeeks: mm.followSeeks, rateFixes: mm.rateFixes,
        stalls: mm.stalls, stallMs: Math.round(mm.stallMs), version: SYNC_VERSION,
        ...(mode.current === "rate" ? { leadMs: Math.round(mm.lead.value * 1000) } : {}),
        rttMs: Number.isFinite(c.clock.rtt()) ? c.clock.rtt() : 0,
        uncertaintyMs: Number.isFinite(c.clock.uncertaintyMs()) ? c.clock.uncertaintyMs() : 0,
      };
      mm.seeks = mm.followSeeks = mm.rateFixes = mm.stalls = mm.stallMs = 0;
      void fetch(`/api/rooms/${props.roomId}/sync-report`, {
        method: "POST", keepalive: leaving,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }).catch(() => {});
    };
    const reportTimer = setInterval(() => report(), 30_000);
    const onHide = () => report(true);
    window.addEventListener("pagehide", onHide);

    // Live numbers for the stats panel, twice a second
    const liveTimer = setInterval(() => {
      const v = videoRef.current, st = state.current;
      if (!v || !st || !c.clock.ready) return;
      const exp = expectedPosition(st, c.clock.serverNow(), Number.isFinite(v.duration) ? v.duration : Infinity);
      const sess = m.current.session;
      setLive({
        driftMs: Math.round((v.currentTime - exp) * 1000), rate: v.playbackRate,
        rttMs: c.clock.rtt(), uncertaintyMs: c.clock.uncertaintyMs(),
        p50: percentile(sess, 50), p95: percentile(sess, 95), leadMs: Math.round(m.current.lead.value * 1000),
      });
    }, 500);

    return () => {
      report(true);
      clearInterval(timer); clearInterval(reportTimer); clearInterval(liveTimer);
      window.removeEventListener("pagehide", onHide);
      c.stop(); conn.current = null;
    };
  }, [name, props.roomId, apply, follow]);

  // Re-apply once the video knows its length (late joiners jump to the right spot),
  // and count buffering stalls while the room is playing
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onMeta = () => apply();
    const onWaiting = () => {
      if (state.current?.playing && !m.current.stallStart) { m.current.stalls++; m.current.stallStart = performance.now(); }
    };
    const onPlaying = () => {
      if (m.current.stallStart) { m.current.stallMs += performance.now() - m.current.stallStart; m.current.stallStart = 0; }
    };
    v.addEventListener("loadedmetadata", onMeta);
    v.addEventListener("waiting", onWaiting);
    v.addEventListener("playing", onPlaying);
    return () => {
      v.removeEventListener("loadedmetadata", onMeta);
      v.removeEventListener("waiting", onWaiting);
      v.removeEventListener("playing", onPlaying);
    };
  }, [apply]);

  // ---- voice ----
  const mutedRef = useRef(false);

  const markSpeaking = useCallback((uid: string, on: boolean) => {
    setSpeaking((prev) => {
      if (prev.has(uid) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(uid); else next.delete(uid);
      return next;
    });
  }, []);

  // Connect to everyone else who's in voice (and drop people who left)
  function syncVoice(r: RoomInfo) {
    const mine = meRef.current?.uid;
    voice.current?.sync(r.members.filter((m) => m.inVoice && m.uid !== mine).map((m) => m.uid));
  }

  async function joinVoice() {
    const c = conn.current, me0 = meRef.current, token = c?.token();
    if (!c || !me0 || !token) return;
    setVoiceNote("Connecting voice…");
    try {
      const res = await fetch(`/api/rooms/${props.roomId}/ice`, { headers: { Authorization: `Bearer ${token}` } });
      const { iceServers, turn } = await res.json();
      setHasTurn(Boolean(turn));
      const mesh = new VoiceMesh(me0.uid, iceServers, (to, data) => c.send({ type: "signal", to, data }), setPeers);
      await mesh.start(); // asks for the microphone
      voice.current = mesh;
      mesh.setMuted(mutedRef.current);
      stopLocalMeter.current = watchSpeaking(mesh.localStream!, (on) => markSpeaking(me0.uid, on));
      setInVoice(true);
      setVoiceNote(null);
      c.send({ type: "voice", on: true, muted: mutedRef.current });
      syncVoice(infoRef.current);
    } catch (err) {
      const blocked = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
      setVoiceNote(blocked
        ? "Microphone access is blocked. Allow it (the icon in the address bar) and try again."
        : "Couldn't start voice. Is a microphone connected?");
    }
  }

  function leaveVoice() {
    voice.current?.stop();
    voice.current = null;
    stopLocalMeter.current?.();
    stopLocalMeter.current = null;
    setInVoice(false);
    setPeers(new Map());
    setSpeaking(new Set());
    conn.current?.send({ type: "voice", on: false });
  }

  function toggleMute() {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    voice.current?.setMuted(next);
    conn.current?.send({ type: "voice", muted: next });
  }

  // Leave voice when leaving the page
  useEffect(() => () => { voice.current?.stop(); stopLocalMeter.current?.(); }, []);

  const peerFailed = [...peers.values()].some((p) => p.connection === "failed");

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
        >
          <div className="reaction-layer" aria-hidden="true">
            {floating.map((f) => (
              <span key={f.id} className="reaction" style={{ left: `${f.left}%` }}>
                {f.emoji}<small>{f.name}</small>
              </span>
            ))}
          </div>
        </RoomPlayer>
        <div className="reaction-bar" role="group" aria-label="Send a reaction">
          {REACTIONS.map((e) => (
            <button key={e} type="button" aria-label={`React ${e}`} onClick={() => conn.current?.send({ type: "reaction", emoji: e })}>{e}</button>
          ))}
        </div>
        {STATUS_TEXT[status] && <p className="note" aria-live="polite">{STATUS_TEXT[status]}</p>}
        {notice && <p className="note" aria-live="polite">{notice}</p>}
        <h1>{props.title}</h1>
        <p className="note">License: {props.licenseNote}</p>
      </div>

      <aside className="room-side">
        <h2>In the room</h2>
        <ul className="people">
          {info.members.map((m) => (
            <li key={m.uid} className={speaking.has(m.uid) && !m.muted ? "speaking" : undefined}>
              <span>
                {m.name}{m.uid === me?.uid ? " (you)" : ""}
                {m.inVoice && <span className="voice-tag">{m.muted ? "muted" : "in voice"}</span>}
                {m.inVoice && inVoice && m.uid !== me?.uid && peers.get(m.uid)?.connection !== "connected" && (
                  <span className="voice-tag">{peers.get(m.uid)?.connection === "failed" ? "can't connect" : "connecting…"}</span>
                )}
              </span>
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
        <div className="voice-controls">
          {!inVoice ? (
            <button type="button" className="button" onClick={joinVoice} disabled={!me}>Join voice</button>
          ) : (
            <>
              <button type="button" className="button" onClick={toggleMute}>{muted ? "Unmute" : "Mute"}</button>
              <button type="button" className="link-button" onClick={leaveVoice}>Leave voice</button>
            </>
          )}
        </div>
        {voiceNote && <p className="note" role="status">{voiceNote}</p>}
        {inVoice && peerFailed && (
          <p className="note">
            Voice couldn&apos;t reach someone. {hasTurn ? "Their network may be blocking it." : "Their network probably needs a relay (TURN), which isn't set up yet."}
          </p>
        )}
        {[...peers.entries()].map(([uid, p]) => p.stream && (
          <PeerAudio key={uid} stream={p.stream} onSpeaking={(on) => markSpeaking(uid, on)} />
        ))}
        {isHost && (
          <label className="check">
            <input type="checkbox" checked={info.controlMode === "all"}
              onChange={(e) => conn.current?.send({ type: "setControl", mode: e.target.checked ? "all" : "host" })} />
            Let everyone play, pause and seek
          </label>
        )}
        {!canControl && <p className="note">The host controls playback.</p>}
        <button type="button" className="button" onClick={copyInvite}>{copied ? "Link copied" : "Copy invite link"}</button>
        <button type="button" className="link-button" onClick={() => setShowStats(!showStats)}>
          {showStats ? "Hide sync stats" : "Show sync stats"}
        </button>
        {showStats && (
          <dl className="stats">
            <dt>Off by</dt><dd>{live.driftMs} ms{live.driftMs > 0 ? " (ahead)" : live.driftMs < 0 ? " (behind)" : ""}</dd>
            <dt>Speed</dt><dd>{live.rate.toFixed(3)}x</dd>
            <dt>This session</dt><dd>p50 {fmtMs(live.p50)}, p95 {fmtMs(live.p95)}</dd>
            <dt>Ping</dt><dd>{fmtMs(live.rttMs)} round trip</dd>
            <dt>Clock accuracy</dt><dd>within {fmtMs(live.uncertaintyMs)}</dd>
            <dt>Jump lead</dt><dd>{live.leadMs} ms (learned)</dd>
            <dt>Method</dt><dd>{mode.current === "rate" ? "speed nudging" : "jump only"}</dd>
          </dl>
        )}
        <p className="note">Up to 5 people. Anyone with the link can join.</p>
      </aside>
    </div>
  );
}
