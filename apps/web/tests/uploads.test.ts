import { describe, expect, it } from "vitest";
import { isVideoId, newVideoId, parseNewUpload, planParts } from "@/lib/uploads.ts";
import { idempotencyKeyFor, videoStatusFor } from "@/lib/pulsequeue.ts";

const MB = 1024 * 1024;
const good = { title: "My clip", licenseNote: "Filmed by me", rightsConfirmed: true, sizeBytes: 25 * MB, contentType: "video/mp4" };

describe("upload plan", () => {
  it("splits files into 10 MB parts", () => {
    expect(planParts(25 * MB)).toEqual({ partSize: 10 * MB, partCount: 3 });
    expect(planParts(200 * MB).partCount).toBe(20);
    expect(planParts(1).partCount).toBe(1);
  });

  it("makes unguessable 22-character video ids", () => {
    const a = newVideoId(), b = newVideoId();
    expect(a).not.toBe(b);
    expect(isVideoId(a)).toBe(true);
    expect(isVideoId("../../etc/passwd")).toBe(false);
  });
});

describe("checking a new upload request", () => {
  it("accepts a good request", () => {
    expect(parseNewUpload(good).ok).toBe(true);
  });

  it("needs a title, a license note and the rights checkbox", () => {
    expect(parseNewUpload({ ...good, title: " " }).ok).toBe(false);
    expect(parseNewUpload({ ...good, licenseNote: "" }).ok).toBe(false);
    expect(parseNewUpload({ ...good, rightsConfirmed: false }).ok).toBe(false);
  });

  it("rejects non-video types and bad sizes", () => {
    expect(parseNewUpload({ ...good, contentType: "image/png" }).ok).toBe(false);
    expect(parseNewUpload({ ...good, sizeBytes: -1 }).ok).toBe(false);
    expect(parseNewUpload({ ...good, sizeBytes: "lots" }).ok).toBe(false);
    expect(parseNewUpload(null).ok).toBe(false);
  });
});

describe("PulseQueue", () => {
  it("maps job states to what the uploader sees", () => {
    expect(["queued", "processing", "retrying", "done", "dead", "failed"].map(videoStatusFor))
      .toEqual(["queued", "transcoding", "transcoding", "ready", "failed", "failed"]);
  });

  it("uses the video id as the idempotency key", () => {
    expect(idempotencyKeyFor("abc")).toBe("transcode-abc");
  });
});
