"use client";
import { useActionState, useState } from "react";
import { deleteVideoAction } from "./actions.ts";

// Two steps, so one stray click can't delete a video
export default function DeleteButton({ id }: { id: string }) {
  const [sure, setSure] = useState(false);
  const [state, action, pending] = useActionState(deleteVideoAction.bind(null, id), {});

  return (
    <form action={action} className="delete">
      {!sure ? (
        <button type="button" className="link-button" onClick={() => setSure(true)}>Delete video</button>
      ) : (
        <>
          <span>This removes the video and all its files.</span>
          <button type="submit" className="button danger" disabled={pending}>
            {pending ? "Deleting…" : "Delete video"}
          </button>
          <button type="button" className="link-button" onClick={() => setSure(false)} disabled={pending}>Keep it</button>
        </>
      )}
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </form>
  );
}
