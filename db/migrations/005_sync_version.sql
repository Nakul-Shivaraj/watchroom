-- Which version of the sync code produced a report, so before/after can be compared
-- without mixing sessions. Reports from before this column existed are 'v1'.
ALTER TABLE sync_reports ADD COLUMN version text NOT NULL DEFAULT 'v1';

-- Label existing reports: speed-nudging reports that saved a jump lead came from v2.
UPDATE sync_reports SET version = 'v2' WHERE mode = 'rate' AND lead_ms IS NOT NULL;
-- The jump-only method never used a lead; clear the value it reported by mistake.
UPDATE sync_reports SET lead_ms = NULL WHERE mode = 'seek';
