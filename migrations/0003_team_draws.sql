-- Live team draws (2v2) and per-member faction choices.
CREATE TABLE IF NOT EXISTS team_draws (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reveal_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS team_draws_tournament ON team_draws(tournament_id, created_at);
ALTER TABLE team_members ADD COLUMN faction_id TEXT REFERENCES factions(id);
ALTER TABLE team_members ADD COLUMN faction_locked_at TEXT;
