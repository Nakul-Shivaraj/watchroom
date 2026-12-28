"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

// While a video is processing, check every 3 seconds and reload the page when it changes
export default function StatusWatcher({ id, status }: { id: string; status: string }) {
  const router = useRouter();
  useEffect(() => {
    if (status === "ready" || status === "failed" || status === "uploading") return;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/videos/${id}/status`, { cache: "no-store" }).catch(() => null);
      if (res?.ok && (await res.json()).status !== status) router.refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [id, status, router]);
  return null;
}
