"use client";
import { useEffect, useRef } from "react";
import { watchSpeaking } from "@/lib/voice.ts";

// Plays one person's voice (no visible element) and reports when they're speaking
export default function PeerAudio({ stream, onSpeaking }: { stream: MediaStream; onSpeaking: (s: boolean) => void }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
    return watchSpeaking(stream, onSpeaking);
  }, [stream, onSpeaking]);
  return <audio ref={ref} autoPlay />;
}
