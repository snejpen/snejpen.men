-- Run these in Cloudflare: Storage & databases > D1 > snejpendb > Console.
-- (Paste one statement at a time if the console complains about several at once.)

CREATE TABLE tts_entries (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT NOT NULL,
  service    TEXT NOT NULL CHECK (service IN ('Amazing TTS', 'TTS Monster', 'Tangia', 'Other')),
  author     TEXT NOT NULL,
  approved   INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1)),   -- 0 = waiting for the admin, 1 = shown
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE tts_votes (
  tts_id     INTEGER NOT NULL REFERENCES tts_entries(id) ON DELETE CASCADE,
  voter_id   TEXT NOT NULL,
  value      INTEGER NOT NULL CHECK (value IN (1, -1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tts_id, voter_id)
);

CREATE INDEX idx_tts_entries_service ON tts_entries (approved, service, id);
CREATE INDEX idx_tts_entries_author  ON tts_entries (author COLLATE NOCASE);

-- Already created the tables from the earlier version? Don't re-run the above. Run this instead:
--   ALTER TABLE tts_entries ADD COLUMN approved INTEGER NOT NULL DEFAULT 0;
--   UPDATE tts_entries SET approved = 1;   -- optional: approve everything that's already there

-- ---------- Escape the chat: speedrun leaderboard ----------
-- Safe to run more than once (IF NOT EXISTS). From the repo folder you can also run:
--   npx wrangler d1 execute snejpendb --remote --command "<paste one CREATE statement>"

-- One row per started run. The token is random and single-use; started_at/finished_at are the Worker's clock (ms).
CREATE TABLE IF NOT EXISTS etc_runs (
  token       TEXT PRIMARY KEY,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  time_ms     INTEGER,
  route       TEXT,                                                    -- the bosses killed, e.g. 'tidebreaker'
  submitted   INTEGER NOT NULL DEFAULT 0 CHECK (submitted IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_etc_runs_started ON etc_runs (started_at);
-- Per-boss times (added with the per-boss leaderboard): a JSON list of {id, in, out, ms} per boss fight.
-- Run this once; running it again only gives a harmless "duplicate column" error.
ALTER TABLE etc_runs ADD COLUMN splits TEXT;

-- The leaderboards: one row per uploaded time. route = which board:
--   'tidebreaker@v2'       full runs (all bosses, total time)
--   'boss:tidebreaker@v2'  per-boss times (single-boss runs and each boss of a full run)
CREATE TABLE IF NOT EXISTS etc_times (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  route      TEXT NOT NULL,
  name       TEXT NOT NULL,
  time_ms    INTEGER NOT NULL CHECK (time_ms > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_etc_times_route ON etc_times (route, time_ms);

-- Remove a bad entry by hand:
--   SELECT id, name, time_ms, created_at FROM etc_times ORDER BY time_ms LIMIT 20;
--   DELETE FROM etc_times WHERE id = 123;
