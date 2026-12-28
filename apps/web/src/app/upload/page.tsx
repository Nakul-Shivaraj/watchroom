import { requireUser } from "@/lib/session.ts";
import UploadForm from "./UploadForm.tsx";

export default async function UploadPage() {
  await requireUser();
  return (
    <main>
      <h1>Upload a video</h1>
      <p className="lede">
        Only your own clips or videos with an open license, like Blender&apos;s open movies.
        Videos are unlisted: people can watch with the link.
      </p>
      <UploadForm />
    </main>
  );
}
