import { describe, expect, it } from "vitest";
import { formatDuration } from "@/lib/format.ts";
import { canDelete } from "@/lib/videos.ts";
import type { User } from "@/lib/auth.ts";

const base: User = { id: "u1", email: "a@x", role: "user", isDemo: true, quotaBytes: 1, dailyUploadLimit: 1 };

describe("watching", () => {
  it("formats video length as m:ss", () => {
    expect(formatDuration("125.4")).toBe("2:05");
    expect(formatDuration(52)).toBe("0:52");
    expect(formatDuration(600)).toBe("10:00");
    expect(formatDuration(null)).toBe("0:00");
  });

  it("only the uploader or an admin can delete", () => {
    const video = { owner_id: "u1" };
    expect(canDelete(base, video)).toBe(true);
    expect(canDelete({ ...base, id: "u2" }, video)).toBe(false);
    expect(canDelete({ ...base, id: "u2", role: "admin" }, video)).toBe(true);
    expect(canDelete(null, video)).toBe(false);
  });
});
