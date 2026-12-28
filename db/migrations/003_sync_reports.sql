-- Sync measurements from viewers' browsers (sent every 30 s while in a room).
-- No foreign key to rooms on purpose: measurements are kept after the daily reset deletes demo rooms.
CREATE TABLE sync_reports (
  id              bigserial PRIMARY KEY,
  room_id         text NOT NULL,
  viewer          text NOT NULL,          -- one-way hash of the viewer's room id
  mode            text NOT NULL CHECK (mode IN ('rate', 'seek')),  -- which correction method was running
  errors_ms       integer[] NOT NULL,     -- |position - expected| every 250 ms while playing
  steady          boolean[] NOT NULL,     -- false within 2 s of a play/pause/seek or a catch-up jump
  seeks           integer NOT NULL,       -- catch-up jumps
  rate_fixes      integer NOT NULL,       -- speed corrections started
  stalls          integer NOT NULL,       -- buffering stops
  stall_ms        integer NOT NULL,       -- time spent buffering
  rtt_ms          real,                   -- best ping round trip
  uncertainty_ms  real,                   -- how wrong the clock estimate could be (rtt / 2)
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (cardinality(errors_ms) = cardinality(steady))
);
CREATE INDEX sync_reports_created ON sync_reports (created_at);
