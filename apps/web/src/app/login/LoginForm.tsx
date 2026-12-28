"use client";
import { useActionState } from "react";
import { login, type LoginState } from "./actions.ts";

export default function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(login, {});
  return (
    <form action={action} className="form">
      <label>
        Email
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <div>
        <button className="button" type="submit" disabled={pending}>
          {pending ? "Logging in…" : "Log in"}
        </button>
      </div>
    </form>
  );
}
