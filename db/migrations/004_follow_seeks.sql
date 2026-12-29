-- Split jumps into two kinds: catching up after drift (seeks) vs following a room change
-- like the host seeking (follow_seeks). Older reports count both as seeks.
ALTER TABLE sync_reports ADD COLUMN follow_seeks integer NOT NULL DEFAULT 0;
ALTER TABLE sync_reports ADD COLUMN lead_ms real;  -- learned jump lead at report time
