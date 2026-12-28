// Sends the parts of a file, a few at a time, retrying each one if the connection drops.
// No browser code in here (the caller passes in how to send one part), so it's easy to test.

export type SendPart = (partNumber: number, onProgress: (loadedBytes: number) => void) => Promise<void>;

export type SendOptions = {
  parts: number[];                 // part numbers still to send (already-sent ones are left out)
  sendPart: SendPart;
  concurrency?: number;            // parts in flight at once
  maxAttempts?: number;            // tries per part before giving up
  onPartProgress?: (partNumber: number, loadedBytes: number) => void;
  onPartDone?: (partNumber: number) => void;
  sleep?: (ms: number) => Promise<void>;
  waitUntilOnline?: () => Promise<void>;
};

export type SendResult = { ok: true } | { ok: false; remainingParts: number[]; error: string };

// Wait 1s, 2s, 4s, 8s, then 15s between tries
export const backoffMs = (attempt: number) => Math.min(15_000, 1000 * 2 ** (attempt - 1));

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function sendParts(opts: SendOptions): Promise<SendResult> {
  const {
    parts, sendPart, concurrency = 3, maxAttempts = 6, onPartProgress, onPartDone,
    sleep = realSleep, waitUntilOnline = async () => {},
  } = opts;

  const queue = [...parts];
  const done = new Set<number>();
  let stopped = false;
  let lastError = "";

  async function worker() {
    while (!stopped && queue.length) {
      const partNumber = queue.shift()!;
      for (let attempt = 1; ; attempt++) {
        try {
          await sendPart(partNumber, (loaded) => onPartProgress?.(partNumber, loaded));
          done.add(partNumber);
          onPartDone?.(partNumber);
          break;
        } catch (err) {
          onPartProgress?.(partNumber, 0); // that part's progress starts over
          lastError = err instanceof Error ? err.message : String(err);
          if (attempt >= maxAttempts || stopped) {
            stopped = true; // stop starting new parts; the upload can be resumed later
            return;
          }
          await waitUntilOnline();
          await sleep(backoffMs(attempt));
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, parts.length) }, worker));
  const remainingParts = parts.filter((p) => !done.has(p));
  return remainingParts.length ? { ok: false, remainingParts, error: lastError } : { ok: true };
}
