-- Opt-in invitations: an organiser invites registered players; each one accepts or declines.
-- "Accepted" is not stored: it is simply being entered in the tournament.
CREATE TABLE IF NOT EXISTS tournament_invites (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','declined')),
  invited_by TEXT REFERENCES users(id),
  invited_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  responded_at TEXT,
  PRIMARY KEY (tournament_id, player_id)
);
CREATE INDEX IF NOT EXISTS tournament_invites_player ON tournament_invites(player_id, status);

-- Email is retired: reminders that only went by email now go to the inbox and Discord,
-- and email is dropped from every other rule.
UPDATE notification_rules SET channels = '["inbox","discord"]' WHERE channels = '["email"]';
UPDATE notification_rules SET channels = (SELECT json_group_array(value) FROM json_each(notification_rules.channels) WHERE value != 'email') WHERE channels LIKE '%"email"%';
UPDATE deliveries SET status = 'cancelled', last_error = 'Email notifications were retired' WHERE channel = 'email' AND status = 'pending';
