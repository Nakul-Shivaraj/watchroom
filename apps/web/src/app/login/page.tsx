import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session.ts";
import LoginForm from "./LoginForm.tsx";

export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/");
  return (
    <main>
      <h1>Log in</h1>
      <p className="lede">You need an account to upload. Anyone with a video link can watch without one.</p>
      <LoginForm />
      <p className="note">
        Trying it out? Use <code>demo1@watchroom.dev</code> with password <code>watchroom-demo</code>.
        Demo uploads are cleared every day.
      </p>
    </main>
  );
}
