import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser } from "@/lib/session.ts";
import { logout } from "./login/actions.ts";
import "./globals.css";

export const metadata: Metadata = {
  title: "WatchRoom",
  description: "Watch videos together, in sync.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  return (
    <html lang="en">
      <body>
        <header className="bar">
          <Link href="/" className="wordmark">WatchRoom</Link>
          {user ? (
            <form action={logout} className="who">
              <span>{user.email}</span>
              <button className="link-button" type="submit">Log out</button>
            </form>
          ) : (
            <Link href="/login" className="who">Log in</Link>
          )}
        </header>
        {children}
      </body>
    </html>
  );
}
