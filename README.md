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

Jumps to a spot that isn't downloaded yet aim slightly ahead: the video has to download
that part first, so it lands behind. Each viewer learns how long those jumps take (the
"jump lead", shown in sync stats) and aims that far ahead. Jumps within what's already
downloaded are near-instant and get no lead.

Each report records the sync code version, and `npm run metrics:sync` shows each version
separately, so changes are compared without mixing sessions.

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

**Test routine** (two windows, about 4 minutes, on a video at least 4 minutes long). Every
version should be measured with this same routine, or the numbers aren't comparable:
1. Play 60 s without touching anything.
2. Seek forward to a part not watched yet (not downloaded); play 30 s.
3. Seek back to a part already watched (downloaded); play 30 s.
4. Pause 5 s, then play 60 s.
5. Close both windows (sends the last report), then run `npm run metrics:sync`.

**Real measurements** (Dec 2026, two windows on one laptop):

| Version | Routine | Samples | p50 | p95 | p95 steady |
| --- | --- | --- | --- | --- | --- |
| Jump only (Step 2) | informal | 259 | 110 ms | 255 ms | 254 ms |
| v1: speed nudging | informal | 709 | 14 ms | 133 ms | 43 ms |
| v2: + jump lead on every jump | informal | 234 | 41 ms | 496 ms | 317 ms |
| v3: + jump lead only for unloaded spots | routine | 1013 | 14 ms | 211 ms | **48 ms** |
| v4: v3 without the lead | routine | 1215 | 15 ms | 467 ms | **281 ms** |

What this shows, and a mistake worth recording:
- **The fair comparison is v3 vs v4** (same routine, same code except the lead):
  steady p95 48 ms with the lead vs 281 ms without. Jumps to undownloaded spots land
  hundreds of ms behind, just under the 1 s "jump again" limit, so without the lead the
  speed nudging takes several seconds to close the gap. **v3 is the current version.**
- **v2's idea was right but too broad:** a lead on every jump overshot on near-instant jumps.
- **The mistake:** after v3, I compared it to v1, saw no gain, and removed the lead (v4).
  But v1 was measured informally, mostly without seeking to undownloaded spots, so the two
  weren't comparable. v4's numbers exposed that, and v3 was restored. Lesson: only compare
  versions measured with the same routine.
- **"All samples" p95 misses the 100 ms target** because it includes the 2 s after every
  play, pause and seek. "Time to get back within 50 ms after a jump" is planned for Step 5
  as a fairer measure of that part.
- **To do:** re-measure the jump-only baseline (`?sync=seek`) with the routine.
- Limits: a few minutes per version, and both windows shared one clock (uncertainty 0 to
  1 ms). Two separate devices will be worse.

### Voice and reactions (Step 4)

- **Voice only** (no video), for 2 to 5 people. Click **Join voice** in a room; the browser
  asks for the microphone once. There's a mute button, and a highlight on whoever is speaking.
- **Mesh:** each person in voice connects directly to every other person (WebRTC). With 5
  people that's 4 audio streams up and 4 down per person, which is fine for voice; a bigger
  room would need a media server (SFU) instead.
- **Signalling through the room server:** the Go server only passes connection setup messages
  (offers, answers, network candidates) between two people in the same room. Audio never goes
  through it.
- **Connecting at the same moment:** the "perfect negotiation" pattern. In each pair, one side
  is polite (takes back its own offer and accepts the other's) and one is impolite, decided by
  comparing ids, so both agree. Offers and answers are created explicitly rather than with
  newer shortcuts, which keeps older browsers (and the Node test library) working.
- **One step at a time:** browsers apply offers and answers asynchronously, so each person's
  setup messages are handled strictly in order, and network candidates that arrive before
  their offer are held until it's applied. (The first version handled them in parallel; it
  passed the Node test but failed in Chrome. The test now has a "slow browser" mode that adds
  Chrome-like delays and strictness, and it reproduces that bug against the old code.)
- **Getting through networks:** free public STUN works on most home networks. When a direct
  path is blocked, a TURN relay carries the audio: Metered's free Open Relay (20 GB a month;
  voice is roughly 50 MB per person per hour). Its credentials URL holds the API key, so it
  stays on the server, and browsers get short-lived credentials from `/api/rooms/:id/ice`.
  Without it set, voice falls back to STUN only, and the room says so if someone can't connect.
- **Reactions** (six fixed emojis) go through the room server, not WebRTC, so they work even
  if someone's voice connection fails. The server allows only those six and limits each
  person to 3 a second.
- **Tested for real:** `npm run test:voice` runs three WebRTC participants (Node's wrtc
  library, real audio tones) through the real Go server, in normal and "slow browser" mode:
  all joining at the same moment, audio arriving, mute, leave, rejoin, a closed tab, and no
  setup errors along the way. It runs in CI.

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
- Step 4 (voice and reactions): done.
- Next, Step 5: metrics dashboard, browser tests (Playwright), deploy. Planned browser test:
  a single click on the room's seek bar moves everyone (regression test for a bug where the
  click was read from React state before it updated, so a single click snapped back).

## Roadmap after Step 5 (bonus)

- **YouTube watch parties** through the official embedded player only (no downloading or
  re-hosting). Own uploads stay the priority. YouTube only allows a fixed set of playback
  speeds, so sync falls back to small jumps, and its sync numbers are tracked separately.
  Videos whose owners disabled embedding won't play.
- Other streaming sites (Netflix and similar) use DRM and can't be embedded; they would need
  a browser extension where each person uses their own account. To be evaluated later.
- Auto-captions and search inside videos.
