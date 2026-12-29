// Voice chat, for real: three WebRTC participants (Node's wrtc library, real audio),
// connecting through the real Go room server. Needs the room server running:
//   cd room-server && ROOM_TOKEN_SECRET=... PORT=8091 go run .
//   cd apps/web && ROOM_TOKEN_SECRET=... ROOM_SERVER_WS=ws://localhost:8091 npm run test:voice
import { createRequire } from "node:module";
import { VoiceMesh, type PeerState } from "../src/lib/voice.ts";
import { signRoomToken } from "../src/lib/rooms.ts";
const require = createRequire(import.meta.url);
const wrtc = require("@roamhq/wrtc");
const { RTCAudioSource, RTCAudioSink } = wrtc.nonstandard;

const SECRET = process.env.ROOM_TOKEN_SECRET ?? "";
const WS = process.env.ROOM_SERVER_WS ?? "ws://localhost:8091";
if (SECRET.length < 32) throw new Error("Set ROOM_TOKEN_SECRET (same as the room server)");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: string[] = [];
const check = (name: string, ok: boolean, detail = "") => results.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);

// A fake microphone playing a tone, so we can check audio really arrives
function fakeMic(freq: number) {
  const source = new RTCAudioSource();
  const track = source.createTrack();
  let t = 0;
  const timer = setInterval(() => {
    const samples = new Int16Array(480);
    for (let i = 0; i < 480; i++, t++) samples[i] = Math.round(8000 * Math.sin((2 * Math.PI * freq * t) / 48000));
    source.onData({ samples, sampleRate: 48000, bitsPerSample: 16, channelCount: 1, numberOfFrames: 480 });
  }, 10);
  return { stream: new wrtc.MediaStream([track]), stop: () => { clearInterval(timer); track.stop(); } };
}

// Real browsers apply offers/answers asynchronously and Chrome rejects a candidate that
// arrives before its offer is applied. wrtc is faster and more forgiving, so in "slow
// browser" mode we add random delays and Chrome's strictness.
const SLOW = process.env.VOICE_TEST_SLOW === "1";
function makePeer(cfg: RTCConfiguration) {
  const real = new wrtc.RTCPeerConnection(cfg);
  if (!SLOW) return real;
  const delay = () => sleep(Math.random() * 60);
  return new Proxy(real, {
    get(t: any, prop) {
      if (prop === "setRemoteDescription" || prop === "setLocalDescription")
        return async (d: any) => { await delay(); return t[prop](d); };
      if (prop === "addIceCandidate")
        return async (c: any) => {
          if (!t.remoteDescription) throw new DOMException("The remote description was null", "InvalidStateError");
          await delay();
          return t.addIceCandidate(c);
        };
      const v = t[prop];
      return typeof v === "function" ? v.bind(t) : v;
    },
    set(t: any, prop, v) { t[prop] = v; return true; },
  });
}
const problems: string[] = [];
const origWarn = console.warn;
console.warn = (...args: unknown[]) => { problems.push(args.map(String).join(" ")); };

class Person {
  ws!: WebSocket; mesh!: VoiceMesh; peers = new Map<string, PeerState>(); mic = fakeMic(440);
  members: any[] = []; energy = new Map<string, number>(); sinks: any[] = [];
  uid: string; name: string;
  constructor(uid: string, name: string) { this.uid = uid; this.name = name; }
  async connect() {
    const tok = signRoomToken({ r: "voiceroom1234567890abc", v: "vid", n: this.name, u: this.uid, c: this.uid === "u:a", exp: Math.floor(Date.now() / 1000) + 600 }, SECRET);
    this.ws = new WebSocket(`${WS}/ws?token=${tok}`);
    this.mesh = new VoiceMesh(this.uid, [], (to, data) => this.ws.send(JSON.stringify({ type: "signal", to, data })),
      (p) => { this.peers = p; this.watchAudio(p); },
      { createPeer: makePeer, getMic: async () => this.mic.stream });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "room") { this.members = m.members; this.mesh.sync(m.members.filter((x: any) => x.inVoice && x.uid !== this.uid).map((x: any) => x.uid)); }
      if (m.type === "signal") void this.mesh.handleSignal(m.from, m.data);
    };
    await new Promise((r) => (this.ws.onopen = r));
  }
  watchAudio(p: Map<string, PeerState>) {
    for (const [uid, st] of p) {
      if (!st.stream || this.sinks.some((s) => s.uid === uid && s.stream === st.stream)) continue;
      const sink = new RTCAudioSink(st.stream.getAudioTracks()[0]);
      sink.ondata = (d: any) => {
        let sum = 0; for (const v of d.samples) sum += v * v;
        this.energy.set(uid, Math.sqrt(sum / d.samples.length));
      };
      this.sinks.push({ uid, stream: st.stream, sink });
    }
  }
  async joinVoice() { await this.mesh.start(); this.ws.send(JSON.stringify({ type: "voice", on: true })); }
  leaveVoice() { this.mesh.stop(); this.ws.send(JSON.stringify({ type: "voice", on: false })); }
  mute(m: boolean) { this.mesh.setMuted(m); this.ws.send(JSON.stringify({ type: "voice", muted: m })); }
  connected() { return [...this.peers.entries()].filter(([, p]) => p.connection === "connected").map(([u]) => u).sort(); }
  close() { this.sinks.forEach((s) => s.sink.stop()); this.mesh.stop(); this.mic.stop(); this.ws.close(); }
}

async function waitFor(cond: () => boolean, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await sleep(100); }
  return false;
}

const a = new Person("u:a", "A"), b = new Person("g:b", "B"), c = new Person("g:c", "C");
for (const p of [a, b, c]) await p.connect();
await sleep(300);

// Everyone joins voice at the same moment: worst case for colliding offers
const t0 = Date.now();
await Promise.all([a.joinVoice(), b.joinVoice(), c.joinVoice()]);
const allUp = await waitFor(() => a.connected().length === 2 && b.connected().length === 2 && c.connected().length === 2);
check("3 people join voice at once: all 3 pairs connect", allUp, `${Date.now() - t0} ms; A:${a.connected()} B:${b.connected()} C:${c.connected()}`);

const heard = await waitFor(() => (c.energy.get("u:a") ?? 0) > 1000 && (a.energy.get("g:b") ?? 0) > 1000);
check("audio really arrives (C hears A's tone, A hears B's)", heard, `C<-A energy ${Math.round(c.energy.get("u:a") ?? 0)}`);

a.mute(true);
const silent = await waitFor(() => (c.energy.get("u:a") ?? 9999) < 50);
check("muting A makes A silent for the others", silent, `C<-A energy ${Math.round(c.energy.get("u:a") ?? -1)}`);
a.mute(false);
const back = await waitFor(() => (c.energy.get("u:a") ?? 0) > 1000);
check("unmuting brings A's audio back", back);

b.leaveVoice();
const dropped = await waitFor(() => a.connected().join() === "g:c" && c.connected().join() === "u:a" && !a.peers.has("g:b"));
check("B leaves voice: A and C drop B and keep each other", dropped, `A:${a.connected()} C:${c.connected()}`);

await b.joinVoice();
const rejoined = await waitFor(() => a.connected().length === 2 && b.connected().length === 2 && c.connected().length === 2);
check("B rejoins voice: reconnects to both", rejoined, `B:${b.connected()}`);

// B's whole connection drops (closed tab): the server takes B out of voice, others clean up
b.close();
const cleaned = await waitFor(() => !a.peers.has("g:b") && !c.peers.has("g:b"));
check("B closes the tab: others drop B's voice connection", cleaned);

check("no voice setup errors along the way", problems.length === 0, problems.slice(0, 2).join(" | "));
console.log(results.join("\n"));
console.warn = origWarn;
const passed = results.filter((r) => r.startsWith("PASS")).length;
console.log(SLOW ? "(slow browser mode)" : "(normal mode)");
console.log(`\n${passed}/${results.length} passed`);
for (const p of [a, c]) p.close();
setTimeout(() => process.exit(passed === results.length ? 0 : 1), 300);
