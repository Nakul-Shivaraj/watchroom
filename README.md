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

## Demo videos

Seeded demo videos are listed on the home page for everyone and survive the daily
reset. Only use open-license films. A good first one is the Sintel trailer
(52 s, 1080p, Blender Foundation, CC BY 3.0):

```bash
curl -L -o sintel-trailer.mp4 https://download.blender.org/durian/trailer/sintel_trailer-1080p.mp4
npm run seed:video -- "sintel-trailer.mp4" "Sintel (trailer)" "Blender Foundation, durian.blender.org, CC BY 3.0"
```

PulseQueue must be running (it does the transcoding).

## Watching, deleting, daily reset

- `/v/<id>` plays a video with hls.js (Safari plays HLS natively). Quality is automatic,
  with a manual picker.
- Videos are unlisted: anyone with the link can watch, and the page tells search engines
  not to list it. Only seeded demo videos are listed publicly.
- Only the uploader (or an admin) can delete. Delete removes the database rows and every
  R2 file for the video (not while it's still transcoding).
- Daily reset: Vercel Cron calls `/api/cron/reset` once a day (see `vercel.json`), with
  `CRON_SECRET` as a bearer token. It deletes demo users' uploads from the database and R2,
  keeps seeded videos, and sweeps any R2 files that no video owns.
  Run it by hand with `npm run demo:reset`.

## Watch parties (rooms)

Anyone logged in can start a watch party from a video page. Anyone with the room link
can join with a nickname (no account needed). Rooms hold 2 to 5 people.

- **Room server** (`room-server/`, Go + WebSockets) is the source of truth for each room:
  which video, playing or paused, the position, and the server time when that was set.
  Live state is kept in memory; the web app's database only records which rooms exist.
- **Joining:** the web app signs a 12-hour pass (HMAC-SHA256 with `ROOM_TOKEN_SECRET`,
  shared with the room server). The room server checks the signature, so it never needs
  the database. Guests are identified by a random id kept in their browser; others only
  see a one-way scrambled version of it.
- **Control:** the host controls play, pause and seek by default, and can let everyone
  control or hand host to someone else. The room's creator gets host back when they rejoin.
- **Late join and reconnect:** a joiner gets the current state and works out where the
  video should be now. A dropped connection reconnects automatically and keeps its spot
  (and host) for 10 seconds; after that, host goes to whoever joined first.
- **Free hosting sleeps:** the room page first calls `/health` and shows a "waking up"
  message while the server starts.

### Staying in sync (Step 3)

Each viewer works out where the video *should* be right now from the room's state, and
corrects toward it every 250 ms.

**Clock offset:** every 3 seconds the browser pings the room server, NTP-style (our send
time, server receive time, server reply time, our receive time). Of the last 10 pings, it
trusts the one with the shortest round trip; the offset can then be wrong by at most half
that round trip, which is shown as "clock accuracy" in the room's sync stats.

**Drift correction** (drift = our position minus the expected position):

| Drift | What happens |
| --- | --- |
| under 40 ms | nothing (normal speed) |
| 40 ms to 1 s | play up to 10% faster or slower (0.5x the drift per second), until within 15 ms |
| over 1 s | jump to the expected position |

Pitch is preserved by the browser, so a 5% speed change is hard to notice. The gap between
"start at 40 ms" and "stop at 15 ms" stops the speed from flip-flopping at the edge.

**Buffering policy:** keep playing. If one viewer buffers, nobody else waits; when that
viewer's video moves again, it's more than 1 s behind and jumps back into place.

**Measuring:** every 250 ms while the room is playing, each viewer records
\|its position - the expected position\| and sends the samples every 30 seconds
(`sync_reports` table). `npm run metrics:sync` prints p50/p95 per method.

Being honest about what this number means:
- It's each viewer's error against *its own estimate* of the server clock. The true
  error can be larger by up to the clock uncertainty, which is reported alongside.
- Samples while a video is stalled (buffering) aren't counted as sync error; stalls are
  counted separately (how many, and total seconds).
- "Steady" excludes the 2 s after any play, pause, seek or catch-up jump, while the
  video settles. Both numbers are reported.
- Two windows on one computer share a clock, so their clock uncertainty is unusually
  low. Testing across two devices is the more realistic number.
- Not frame-accurate, and not claimed to be. The target is p95 under 100 ms.

**Before/after:** add `?sync=seek` to a room link to use the Step 2 method (jump when more
than 0.75 s off, otherwise do nothing). In a 180 s simulation (`tests/sync-controller.test.ts`)
with a device clock 0.3% fast and up to 15 ms clock error, the old method reached
p50 284 ms / p95 514 ms and the new one p50 22 ms / p95 40 ms. These are **simulated**;
real numbers from browsers come from `npm run metrics:sync`.

### Why there's no Redis (yet)

With **one** room server, every person in a room is connected to the same process, so a
message from one person can be sent straight to the others from memory. Redis would add a
service to run (and pay for) with nothing to do.

**Scale-out path:** with several room servers behind a load balancer, two people in the
same room could land on different servers. Then each server would publish room events to
a Redis channel per room (`room:<id>`) and subscribe to the rooms its own users are in, so
every server can deliver every event. Room state would move to Redis too (or each room
would be pinned to one server by hashing the room id). It was cut because one free
instance doesn't need it, and the project brief caps rooms at 5 people.

### Run the room server locally

Install Go (`winget install GoLang.Go`), then:

```bash
cd room-server
cp .env.example .env     # same ROOM_TOKEN_SECRET as apps/web/.env.local
go run .                 # http://localhost:8080/health
go test -race ./...
```

## Tests

```bash
npm test            # unit tests, plus database tests when DATABASE_URL is set
npm run typecheck
```

## Status

- Step 1 (foundation): done. Browser tests (Playwright) are scheduled for Step 5.
- Step 2 (rooms): done. Go room server, synced play/pause/seek, late join, reconnect,
  host handover.
- Step 3 (sync quality): done. Clock offset, speed-nudging drift correction, buffering
  policy, sync error measurement. Real-browser numbers: run `npm run metrics:sync`.
- Next, Step 4: voice and reactions over WebRTC.
