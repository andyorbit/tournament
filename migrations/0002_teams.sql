-- 2v2 support: a team takes part through a "team player" row (players.team_id set), so standings,
-- fixtures and results work unchanged. team_members lists the real players in each team.
ALTER TABLE players ADD COLUMN team_id TEXT REFERENCES teams(id);
CREATE INDEX IF NOT EXISTS players_team ON players(team_id);
CREATE INDEX IF NOT EXISTS team_members_player ON team_members(player_id);
