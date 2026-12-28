import { describe, expect, it } from "vitest";
import { checkUpload } from "@/lib/quota.ts";

const MB = 1024 * 1024;
const limits = { quotaBytes: 300 * MB, dailyUploadLimit: 3 };
const fresh = { usedBytes: 0, uploadsToday: 0 };

describe("upload rules", () => {
  it("allows a normal upload", () => {
    expect(checkUpload({ sizeBytes: 50 * MB, durationSec: 120 }, fresh, limits)).toEqual({ ok: true });
  });

  it("allows exactly 200 MB and 10 minutes", () => {
    expect(checkUpload({ sizeBytes: 200 * MB, durationSec: 600 }, fresh, limits).ok).toBe(true);
  });

  it("rejects files over 200 MB", () => {
    const r = checkUpload({ sizeBytes: 200 * MB + 1 }, fresh, limits);
    expect(r).toEqual({ ok: false, reason: "Files can be at most 200 MB." });
  });

  it("rejects videos over 10 minutes", () => {
    expect(checkUpload({ sizeBytes: MB, durationSec: 601 }, fresh, limits).ok).toBe(false);
  });

  it("rejects empty files", () => {
    expect(checkUpload({ sizeBytes: 0 }, fresh, limits).ok).toBe(false);
  });

  it("stops at the daily upload limit", () => {
    const r = checkUpload({ sizeBytes: MB }, { usedBytes: 0, uploadsToday: 3 }, limits);
    expect(r.ok).toBe(false);
  });

  it("stops when the file doesn't fit in the space left", () => {
    const r = checkUpload({ sizeBytes: 60 * MB }, { usedBytes: 250 * MB, uploadsToday: 1 }, limits);
    expect(r).toEqual({ ok: false, reason: "Not enough space: 50 MB left of 300 MB." });
  });
});
