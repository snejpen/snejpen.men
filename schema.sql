-- Run these in Cloudflare: Storage & databases > D1 > snejpendb > Console.
-- (Paste one statement at a time if the console complains about several at once.)

CREATE TABLE tts_entries (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT NOT NULL,
  service    TEXT NOT NULL CHECK (service IN ('Amazing TTS', 'TTS Monster', 'Tangia', 'Other')),
  author     TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE tts_votes (
  tts_id     INTEGER NOT NULL REFERENCES tts_entries(id) ON DELETE CASCADE,
  voter_id   TEXT NOT NULL,
  value      INTEGER NOT NULL CHECK (value IN (1, -1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tts_id, voter_id)
);

CREATE INDEX idx_tts_entries_service ON tts_entries (service, id);
CREATE INDEX idx_tts_entries_author  ON tts_entries (author COLLATE NOCASE);
