-- WatchRoom tables for Step 1. Rooms and metrics tables come in later steps.

CREATE TABLE users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email              text NOT NULL,
  password_hash      text NOT NULL,
  role               text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  is_demo            boolean NOT NULL DEFAULT false,   -- demo users' uploads are wiped daily
  quota_bytes        bigint NOT NULL,                  -- total upload size allowed
  daily_upload_limit integer NOT NULL,                 -- uploads allowed per 24 hours
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower ON users (lower(email));

-- We store a hash of the session token, never the token itself
CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE videos (
  id            text PRIMARY KEY,                     -- random, hard to guess (videos are unlisted)
  owner_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         text NOT NULL,
  license_note  text NOT NULL,                        -- who made it and the license (e.g. CC BY 3.0)
  status        text NOT NULL DEFAULT 'uploading'
                CHECK (status IN ('uploading', 'uploaded', 'queued', 'transcoding', 'ready', 'failed')),
  size_bytes    bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 200 * 1024 * 1024),
  duration_sec  numeric CHECK (duration_sec IS NULL OR duration_sec <= 600),
  width         integer,
  height        integer,
  is_seeded     boolean NOT NULL DEFAULT false,       -- seeded demo videos: listed publicly, kept on reset
  source_key    text,                                 -- original file in the private uploads bucket
  upload_id     text,                                 -- R2 multipart upload id (for resuming)
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX videos_owner ON videos (owner_id, created_at DESC);

CREATE TABLE renditions (
  video_id      text NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  name          text NOT NULL,                        -- e.g. 720p
  height        integer NOT NULL,
  bandwidth     integer NOT NULL,                     -- bits per second
  playlist_key  text NOT NULL,
  PRIMARY KEY (video_id, name)
);

-- One transcode job per video (the video id is the PulseQueue idempotency key)
CREATE TABLE jobs (
  video_id           text PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  pulsequeue_job_id  text NOT NULL,
  idempotency_key    text NOT NULL UNIQUE,
  status             text NOT NULL,                   -- last status seen from PulseQueue
  attempts           integer NOT NULL DEFAULT 0,
  transcode_seconds  numeric,
  created_at         timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz
);
