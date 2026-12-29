import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";

let server: Server;
let port = 0;
let mode: "ok" | "fail" = "ok";
let calls = 0;

beforeAll(async () => {
  server = createServer((_req, res) => {
    calls++;
    if (mode === "fail") { res.statusCode = 500; res.end("{}"); return; }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify([{ urls: "turn:global.relay.metered.ca:80", username: "u", credential: "c" }, "junk"]));
  });
  await new Promise<void>((r) => server.listen(0, r));
  port = (server.address() as { port: number }).port;
});
afterAll(() => server.close());
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); calls = 0; mode = "ok"; });

describe("voice connection servers", () => {
  it("without a TURN setting, uses free STUN only", async () => {
    vi.stubEnv("OPENRELAY_CREDENTIALS_URL", "");
    const { iceServers } = await import("@/lib/ice.ts");
    const r = await iceServers();
    expect(r.turn).toBe(false);
    expect(JSON.stringify(r.iceServers)).toContain("stun:");
  });

  it("with TURN set up, adds the relay credentials (and drops junk), and caches them", async () => {
    vi.stubEnv("OPENRELAY_CREDENTIALS_URL", `http://localhost:${port}/creds?apiKey=secret`);
    const { iceServers } = await import("@/lib/ice.ts");
    const r = await iceServers();
    expect(r.turn).toBe(true);
    expect(r.iceServers).toHaveLength(2); // STUN + one TURN entry; the junk entry is dropped
    await iceServers();
    expect(calls).toBe(1); // second call came from the cache
  });

  it("if the TURN provider fails, falls back to STUN instead of breaking voice", async () => {
    mode = "fail";
    vi.stubEnv("OPENRELAY_CREDENTIALS_URL", `http://localhost:${port}/creds`);
    const { iceServers } = await import("@/lib/ice.ts");
    expect((await iceServers()).turn).toBe(false);
  });
});
