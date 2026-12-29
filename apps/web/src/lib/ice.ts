// Which servers browsers use to find a path to each other for voice.
// STUN (free, unlimited) works on most home networks. TURN relays the audio when a direct
// path is blocked (strict NATs, some office and phone networks). We use Metered's free
// Open Relay (20 GB a month), whose credentials come from your dashboard's credentials URL.
// That URL contains your API key, so it stays on the server; browsers only get short-lived credentials.

export const STUN_ONLY: RTCIceServer[] = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.relay.metered.ca:80"] }];

let cache: { at: number; servers: RTCIceServer[] } | null = null;

export async function iceServers(): Promise<{ iceServers: RTCIceServer[]; turn: boolean }> {
  const url = process.env.OPENRELAY_CREDENTIALS_URL;
  if (!url) return { iceServers: STUN_ONLY, turn: false };
  if (cache && Date.now() - cache.at < 10 * 60_000) return { iceServers: cache.servers, turn: true };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), cache: "no-store" });
    const list = (await res.json()) as unknown;
    if (!res.ok || !Array.isArray(list)) throw new Error(`credentials request failed (${res.status})`);
    const turn = list.filter((s): s is RTCIceServer => !!s && typeof s === "object" && "urls" in s);
    cache = { at: Date.now(), servers: [...STUN_ONLY, ...turn] };
    return { iceServers: cache.servers, turn: true };
  } catch (err) {
    console.warn("TURN credentials unavailable, using STUN only:", (err as Error).message);
    return { iceServers: STUN_ONLY, turn: false };
  }
}
