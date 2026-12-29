// Browser side of a room connection: get a pass, wake the room server (free hosts
// sleep when idle), connect, ping for clock sync, and reconnect if the connection drops.
import { Clock, type PlayState } from "./room-sync.ts";

export type ConnStatus = "connecting" | "waking" | "connected" | "reconnecting" | "full" | "replaced" | "failed";
export type Member = { uid: string; name: string; isHost: boolean; inVoice?: boolean; muted?: boolean };
export type RoomInfo = { hostUid: string; controlMode: "host" | "all"; members: Member[] };

export type RoomEvents = {
  status: (s: ConnStatus, detail?: string) => void;
  welcome: (me: Member, state: PlayState) => void;
  state: (state: PlayState, by: string, action: string) => void;
  room: (info: RoomInfo) => void;
  error: (message: string) => void;
  signal: (from: string, data: any) => void;
  reaction: (from: string, name: string, emoji: string) => void;
};

type Pass = { token: string; wsUrl: string; healthUrl: string; expiresAt: number };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RoomConnection {
  readonly clock = new Clock();
  private ws?: WebSocket;
  private pass?: Pass;
  private stopped = false;
  private retries = 0;
  private pingTimer?: ReturnType<typeof setInterval>;
  private pingId = 0;

  constructor(
    private roomId: string,
    private name: string,
    private guestId: string,
    private on: RoomEvents
  ) {}

  start() { void this.run(); }

  stop() {
    this.stopped = true;
    clearInterval(this.pingTimer);
    this.ws?.close(1000);
  }

  // The current pass (used to sign sync reports to the web app)
  token(): string | null { return this.pass?.token ?? null; }

  send(msg: Record<string, unknown>) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private async getPass(): Promise<Pass> {
    // Reuse the pass until 5 minutes before it expires
    if (this.pass && this.pass.expiresAt - Date.now() > 5 * 60_000) return this.pass;
    const res = await fetch(`/api/rooms/${this.roomId}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: this.name, guestId: this.guestId }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Couldn't get a pass for this room.");
    this.pass = body as Pass;
    return this.pass;
  }

  // Free hosting puts the room server to sleep when nobody uses it; the first
  // request wakes it, which can take up to a minute.
  private async wake(healthUrl: string): Promise<boolean> {
    const started = Date.now();
    const slow = setTimeout(() => this.on.status("waking"), 1500);
    try {
      while (!this.stopped && Date.now() - started < 90_000) {
        try {
          const res = await fetch(healthUrl, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
          if (res.ok) return true;
        } catch { /* still asleep */ }
        this.on.status("waking");
        await sleep(2000);
      }
      return false;
    } finally {
      clearTimeout(slow);
    }
  }

  private async run() {
    this.on.status(this.retries ? "reconnecting" : "connecting");
    try {
      const pass = await this.getPass();
      if (!(await this.wake(pass.healthUrl))) {
        this.on.status("failed", "The room server isn't responding. Try again in a minute.");
        return;
      }
      if (!this.stopped) this.open(pass);
    } catch (err) {
      this.on.status("failed", err instanceof Error ? err.message : "Couldn't join the room.");
    }
  }

  private open(pass: Pass) {
    const ws = new WebSocket(`${pass.wsUrl}?token=${encodeURIComponent(pass.token)}`);
    this.ws = ws;

    ws.onopen = () => {
      this.retries = 0;
      this.on.status("connected");
      // A few quick pings to learn the clock offset, then one every 3 seconds
      for (let i = 0; i < 5; i++) setTimeout(() => this.ping(), i * 150);
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.ping(), 3000);
    };

    ws.onmessage = (e) => {
      const received = Date.now();
      let m: any;
      try { m = JSON.parse(e.data); } catch { return; }
      switch (m.type) {
        case "pong": this.clock.add({ t0: m.t0, t1: m.t1, t2: m.t2, t3: received }); break;
        case "welcome": this.on.welcome(m.you, m.state); break;
        case "state": this.on.state(m.state, m.by, m.action); break;
        case "room": this.on.room(m); break;
        case "error": this.on.error(m.message); break;
        case "signal": this.on.signal(m.from, m.data); break;
        case "reaction": this.on.reaction(m.from, m.name, m.emoji); break;
      }
    };

    ws.onclose = (e) => {
      clearInterval(this.pingTimer);
      if (this.stopped) return;
      if (e.code === 4003) return this.on.status("full", "This room is full (5 people max).");
      if (e.code === 4001) return this.on.status("replaced", "You opened this room in another tab.");
      // Anything else: try again, waiting a bit longer each time (1, 2, 4, 8, then 10 s)
      this.retries++;
      this.on.status("reconnecting");
      setTimeout(() => void this.run(), Math.min(10_000, 1000 * 2 ** (this.retries - 1)));
    };
  }

  private ping() {
    this.send({ type: "ping", id: ++this.pingId, t0: Date.now() });
  }
}
