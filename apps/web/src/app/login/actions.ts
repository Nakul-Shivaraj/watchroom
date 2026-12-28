"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getPool } from "@/lib/db.ts";
import { checkLogin, createSession, deleteSession } from "@/lib/auth.ts";
import { readSessionToken, setSessionCookie, SESSION_COOKIE } from "@/lib/session.ts";

export type LoginState = { error?: string };

export async function login(_prev: LoginState, form: FormData): Promise<LoginState> {
  const email = String(form.get("email") || "");
  const password = String(form.get("password") || "");
  if (!email || !password) return { error: "Enter your email and password." };

  const db = getPool();
  const user = await checkLogin(db, email, password);
  if (!user) return { error: "That email and password don't match an account." };

  const { token, expiresAt } = await createSession(db, user.id);
  await setSessionCookie(token, expiresAt);
  redirect("/");
}

export async function logout() {
  await deleteSession(getPool(), await readSessionToken());
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}
