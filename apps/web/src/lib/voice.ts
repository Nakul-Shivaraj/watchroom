// Voice chat: every person in voice connects directly to every other ("mesh"), up to 5 people.
// The room server only passes along the connection setup messages ("signals"); the audio
// itself goes browser to browser (or through a TURN relay when a direct path is blocked).
//
// When two browsers try to start a connection at the same moment, their offers "collide".
// We use the standard "perfect negotiation" pattern: one side of each pair is "polite"
// (takes back its own offer and accepts the other's), the other is "impolite" (ignores the clash).

export type PeerState = { connection: RTCPeerConnectionState; stream: MediaStream | null };

export type VoiceDeps = {
  createPeer: (config: RTCConfiguration) => RTCPeerConnection;
  getMic: () => Promise<MediaStream>;
};

const browserDeps = (): VoiceDeps => ({
  createPeer: (config) => new RTCPeerConnection(config),
  getMic: () => navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  }),
});

type Peer = {
  pc: RTCPeerConnection;
  polite: boolean;
  ignoreOffer: boolean;
  stream: MediaStream | null;
  // Everything for one person happens strictly one step at a time, in order. Browsers apply
  // offers and answers asynchronously, so handling messages in parallel lets a candidate or a
  // new offer slip in before the previous step has finished.
  queue: Promise<void>;
  // Candidates that arrive before their offer/answer has been applied wait here
  waiting: RTCIceCandidateInit[];
};

export class VoiceMesh {
  private mic: MediaStream | null = null;
  private peers = new Map<string, Peer>();
  private inVoice = new Set<string>(); // everyone else in voice, as of the last room update
  private muted = false;

  private myUid: string;
  private iceServers: RTCIceServer[];
  private sendSignal: (to: string, data: unknown) => void;
  private onChange: (peers: Map<string, PeerState>) => void;
  private deps: VoiceDeps;

  constructor(
    myUid: string,
    iceServers: RTCIceServer[],
    sendSignal: (to: string, data: unknown) => void,
    onChange: (peers: Map<string, PeerState>) => void,
    deps?: VoiceDeps
  ) {
    this.myUid = myUid;
    this.iceServers = iceServers;
    this.sendSignal = sendSignal;
    this.onChange = onChange;
    this.deps = deps ?? browserDeps();
  }

  get active() { return this.mic !== null; }
  get localStream() { return this.mic; }

  // Ask for the microphone. Throws if the person says no.
  async start() {
    this.mic = await this.deps.getMic();
    this.setMuted(this.muted);
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.mic?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  }

  // Call whenever the room's member list changes, with everyone else who's in voice
  sync(othersInVoice: string[]) {
    if (!this.mic) return;
    const wanted = new Set(othersInVoice);
    this.inVoice = wanted;
    for (const uid of wanted) if (!this.peers.has(uid)) this.connect(uid);
    for (const uid of [...this.peers.keys()]) if (!wanted.has(uid)) this.close(uid);
  }

  private emit() {
    const out = new Map<string, PeerState>();
    for (const [uid, p] of this.peers) out.set(uid, { connection: p.pc.connectionState, stream: p.stream });
    this.onChange(out);
  }

  private enqueue(peer: Peer, uid: string, step: () => Promise<void>) {
    peer.queue = peer.queue
      .then(() => (peer.pc.signalingState === "closed" ? undefined : step())) // they left: skip leftovers
      .catch((err) => {
        // We closed this connection ourselves (they left) while a step was running: expected, not a problem
        if (peer.pc.signalingState !== "closed") console.warn("voice setup problem with", uid, err);
      });
    return peer.queue;
  }

  private connect(uid: string): Peer {
    const pc = this.deps.createPeer({ iceServers: this.iceServers });
    // Comparing ids gives both sides the same answer about who's polite
    const peer: Peer = { pc, polite: this.myUid > uid, ignoreOffer: false, stream: null, queue: Promise.resolve(), waiting: [] };
    this.peers.set(uid, peer);

    for (const track of this.mic?.getTracks() ?? []) pc.addTrack(track, this.mic!);

    // Explicit createOffer/createAnswer and rollback (not the newer shortcuts), so this
    // also works in older browsers (e.g. older Safari) and in tests.
    pc.onnegotiationneeded = () => this.enqueue(peer, uid, async () => {
      if (pc.signalingState !== "stable") return; // mid-exchange: the current one will finish first
      const offer = await pc.createOffer();
      if (pc.signalingState !== "stable") return;
      await pc.setLocalDescription(offer);
      this.sendSignal(uid, { description: pc.localDescription });
    });
    pc.onicecandidate = ({ candidate }) => { if (candidate) this.sendSignal(uid, { candidate }); };
    pc.ontrack = ({ streams }) => { peer.stream = streams[0] ?? null; this.emit(); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") pc.restartIce(); // try again, finding a new path
      this.emit();
    };
    this.emit();
    return peer;
  }

  private close(uid: string) {
    this.peers.get(uid)?.pc.close();
    this.peers.delete(uid);
    this.emit();
  }

  // A setup message from someone in the room. Handled in order, one at a time per person.
  handleSignal(from: string, data: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) {
    if (!this.mic) return Promise.resolve(); // we're not in voice
    // Only from people who are in voice right now: late messages from someone who just left
    // would otherwise open a "ghost" connection to them
    if (!this.inVoice.has(from)) return Promise.resolve();
    const peer = this.peers.get(from) ?? this.connect(from);
    return this.enqueue(peer, from, () => this.apply(peer, data));
  }

  private async apply(peer: Peer, data: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) {
    const { pc } = peer;
    if (data.description) {
      // Their offer arrived while we're in the middle of our own exchange: a collision
      const collision = data.description.type === "offer" && pc.signalingState !== "stable";
      peer.ignoreOffer = !peer.polite && collision;
      if (peer.ignoreOffer) return; // impolite side: our offer wins, ignore theirs
      if (collision) await pc.setLocalDescription({ type: "rollback" }); // polite side: take ours back
      await pc.setRemoteDescription(data.description);
      if (data.description.type === "offer") {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sendSignal(this.uidOf(peer), { description: pc.localDescription });
      }
      // Now that their side is known, add the candidates that arrived early
      for (const c of peer.waiting.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    } else if (data.candidate) {
      if (!pc.remoteDescription) { peer.waiting.push(data.candidate); return; }
      try {
        await pc.addIceCandidate(data.candidate);
      } catch (err) {
        if (!peer.ignoreOffer) throw err; // candidates for an offer we ignored are expected to fail
      }
    }
  }

  private uidOf(peer: Peer): string {
    for (const [uid, p] of this.peers) if (p === peer) return uid;
    return "";
  }

  stop() {
    this.inVoice = new Set();
    for (const uid of [...this.peers.keys()]) this.close(uid);
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = null;
  }
}

// ---- "is this person speaking?" ----

let ctx: AudioContext | null = null;

// Calls onLevel(true/false) as the stream's volume crosses a threshold. Returns a stop function.
export function watchSpeaking(stream: MediaStream, onSpeaking: (speaking: boolean) => void): () => void {
  ctx ??= new AudioContext();
  void ctx.resume();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  let speaking = false, quietFor = 0;
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
    if (rms > 0.02) { quietFor = 0; if (!speaking) onSpeaking((speaking = true)); }
    else if (speaking && ++quietFor > 4) onSpeaking((speaking = false)); // 400 ms of quiet ends it
  }, 100);
  return () => { clearInterval(timer); source.disconnect(); };
}

export const REACTIONS = ["👍", "😂", "😮", "😢", "❤️", "🔥"] as const;
