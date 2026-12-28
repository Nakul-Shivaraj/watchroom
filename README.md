# WatchRoom

A watch-party video platform: upload a video, it gets transcoded into several
qualities, and friends can watch it together in sync.

Only videos you're allowed to share: your own clips or open-license films
(like Blender's *Big Buck Bunny*). Every video stores a short license note.

## Demo logins

| Email | Password |
| --- | --- |
| `demo1@watchroom.dev` | `watchroom-demo` |
| `demo2@watchroom.dev` | `watchroom-demo` |

Each demo account can store 300 MB and upload 3 videos a day. Demo uploads are
cleared every day. Every upload is limited to 200 MB and 10 minutes.

## How an upload works

1. The browser checks size and length, then asks the app to start an upload.
2. The app checks the user's quota and starts a multipart upload in R2.
3. The browser sends the file **straight to R2** in 10 MB parts, using short-lived
   signed links (video never passes through Vercel). Failed parts retry with backoff;
   if the connection is gone for long, the upload pauses and picking the same file
   again resumes it, even after a page reload.
4. The app joins the parts, checks the real size, and runs `ffprobe` on the file
   to reject non-videos and anything over 10 minutes.
5. The app queues a `transcode` job on [PulseQueue](https://github.com/Nakul-Shivaraj/pulsequeue),
   using the video id as the idempotency key, so a double-click never transcodes twice.
6. A PulseQueue worker runs FFmpeg (360p/720p/1080p HLS), uploads to the public
   media bucket, and deletes the original.

States the uploader sees: uploading, uploaded, queued, transcoding, ready, failed.

## Run locally

Needs Node 22.12+, FFmpeg (for `ffprobe`), a Postgres database (a free Neon
project works), an R2 account, and PulseQueue running with Docker.

```bash
cd apps/web
cp .env.example .env.local      # then paste your DATABASE_URL into it
npm ci
npm run db:migrate              # creates the tables
npm run db:seed                 # creates the demo logins
npm run dev                     # http://localhost:4000 (PulseQueue uses 3000)
```

## Tests

```bash
npm test            # unit tests, plus database tests when DATABASE_URL is set
npm run typecheck
```

## Status

Step 1 (foundation) in progress. Done: logins, quotas, resumable uploads to R2,
ffprobe check, transcoding through PulseQueue. Next: player, video page, delete,
daily demo reset.
