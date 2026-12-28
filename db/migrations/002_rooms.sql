-- Watch-party rooms. Only who created which room for which video lives here;
-- the live state (playing, position, who's in) lives in the Go room server's memory.
CREATE TABLE rooms (
  id          text PRIMARY KEY,                     -- random, hard to guess (rooms are joined by link)
  video_id    text NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  created_by  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rooms_created_by ON rooms (created_by, created_at DESC);
