"use client";
import { useActionState } from "react";
import { startWatchPartyAction } from "./actions.ts";

export default function StartParty({ videoId }: { videoId: string }) {
  const [state, action, pending] = useActionState(startWatchPartyAction.bind(null, videoId), {});
  return (
    <form action={action}>
      <button type="submit" className="button" disabled={pending}>
        {pending ? "Starting…" : "Start a watch party"}
      </button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </form>
  );
}
