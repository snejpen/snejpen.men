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
