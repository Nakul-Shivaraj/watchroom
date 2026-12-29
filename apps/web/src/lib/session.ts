// Next.js glue: read and write the session cookie.
import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getPool } from "./db.ts";
import { getUserByToken, type User } from "./auth.ts";

export const SESSION_COOKIE = "wr_session";

export async function setSessionCookie(token: string, expiresAt: Date) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,                                   // page scripts can't read it
    secure: process.env.NODE_ENV === "production",    // HTTPS only when deployed
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function readSessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

export async function getCurrentUser(): Promise<User | null> {
  const token = await readSessionToken();
  if (!token) return null; // logged out: no need to ask the database
  return getUserByToken(getPool(), token);
}

export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}
