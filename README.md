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

## Run locally

Needs Node 22.12+ and a Postgres database (a free Neon branch works).

```bash
cd apps/web
cp .env.example .env.local      # then paste your DATABASE_URL into it
npm ci
npm run db:migrate              # creates the tables
npm run db:seed                 # creates the demo logins
npm run dev                     # http://localhost:3000
```

## Tests

```bash
npm test            # unit tests, plus database tests when DATABASE_URL is set
npm run typecheck
```

## Status

Step 1 (foundation) in progress. Done: logins, sessions, quotas.
Next: uploads to R2, transcoding, playback.
