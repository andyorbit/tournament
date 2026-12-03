-- Tournament portal schema v1. All timestamps are UTC ISO-8601 strings.
PRAGMA foreign_keys = ON;

CREATE TABLE site_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,            -- JSON
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE communities (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  access_mode TEXT NOT NULL DEFAULT 'private' CHECK (access_mode IN ('private','public_view','open')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id),
  role TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('owner','admin','moderator','player','spectator')),
  email TEXT,                      -- private, lower-cased
  email_verified_at TEXT,
  password_hash TEXT,              -- pbkdf2$iterations$salt$hash
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  timezone TEXT NOT NULL DEFAULT 'Europe/London',
  calendar_token_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;

CREATE TABLE auth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('discord','email')),
  provider_user_id TEXT NOT NULL,
  provider_username TEXT,
  provider_email TEXT,
  provider_email_verified INTEGER NOT NULL DEFAULT 0,
  avatar_url TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (provider, provider_user_id)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,             -- sha256 of the cookie token
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE auth_tokens (          -- magic links, email verification, oauth state
  id TEXT PRIMARY KEY,             -- sha256 of token
  purpose TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  data TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE rate_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

CREATE TABLE invitations (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  community_id TEXT NOT NULL REFERENCES communities(id),
  email TEXT,
  role TEXT NOT NULL DEFAULT 'player',
  tournament_id TEXT,
  player_id TEXT,                   -- claim an admin-created player record
  created_by TEXT REFERENCES users(id),
  expires_at TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE players (               -- permanent player identity (may exist before an account)
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id),
  user_id TEXT UNIQUE REFERENCES users(id),
  display_name TEXT NOT NULL,
  nickname TEXT,
  bio TEXT,
  avatar_media_id TEXT,
  banner_media_id TEXT,
  preferred_faction_id TEXT,
  army_name TEXT,
  favourite_games TEXT,             -- JSON array of game ids
  social_links TEXT,                -- JSON
  visibility TEXT NOT NULL DEFAULT 'community' CHECK (visibility IN ('public','community','private')),
  is_demo INTEGER NOT NULL DEFAULT 0,
  anonymised INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE games (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  genre TEXT,
  version TEXT,
  logo_media_id TEXT,
  banner_media_id TEXT,
  theme TEXT,                        -- JSON theme overrides
  terminology TEXT,                  -- JSON {faction:'Faction', hero:'Commander', map:'Map'}
  features TEXT,                     -- JSON {factions:true, heroes:true, maps:true, score:true}
  match_types TEXT,                  -- JSON ["1v1","2v2"]
  custom_fields TEXT,                -- JSON array of field defs
  attachment_types TEXT,             -- JSON overrides
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (community_id, slug)
);

CREATE TABLE factions (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  name TEXT NOT NULL,
  short_name TEXT,
  description TEXT,
  colour TEXT,
  icon_media_id TEXT,
  banner_media_id TEXT,
  icon_preset TEXT,                  -- built-in original sigil key
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','archived')),
  verified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX factions_game ON factions(game_id, sort_order);

CREATE TABLE heroes (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  faction_id TEXT REFERENCES factions(id),
  name TEXT NOT NULL,
  description TEXT,
  portrait_media_id TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','archived')),
  verified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX heroes_game ON heroes(game_id, faction_id);

CREATE TABLE maps (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  name TEXT NOT NULL,
  description TEXT,
  players TEXT,                      -- e.g. "1v1"
  image_media_id TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','archived')),
  verified INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE tournament_templates (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id),
  game_id TEXT REFERENCES games(id),
  name TEXT NOT NULL,
  description TEXT,
  config TEXT NOT NULL,              -- JSON TournamentConfig
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE tournaments (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id),
  game_id TEXT NOT NULL REFERENCES games(id),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','registration_open','registration_closed','scheduled','active','paused','completed','archived','cancelled')),
  visibility TEXT NOT NULL DEFAULT 'community' CHECK (visibility IN ('public','community')),
  starts_at TEXT,
  ends_at TEXT,
  config TEXT NOT NULL,              -- JSON TournamentConfig (current rules)
  rules_version INTEGER NOT NULL DEFAULT 1,
  theme TEXT,                        -- JSON theme overrides
  hero_media_id TEXT,
  game_version TEXT,
  discord TEXT,                      -- JSON {announceWebhook, resultsWebhook, guildUrl, rooms:[{name,url}]}
  champion_participant_id TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  is_sandbox INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT,
  UNIQUE (community_id, slug)
);

CREATE TABLE rule_versions (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  config TEXT NOT NULL,
  applies TEXT NOT NULL DEFAULT 'future' CHECK (applies IN ('future','retrospective')),
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (tournament_id, version)
);

CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  logo_media_id TEXT
);
CREATE TABLE team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id),
  PRIMARY KEY (team_id, player_id)
);

CREATE TABLE participants (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  player_id TEXT REFERENCES players(id),
  team_id TEXT REFERENCES teams(id),
  seed INTEGER,
  faction_id TEXT REFERENCES factions(id),
  army_name TEXT,
  group_label TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','withdrawn','removed')),
  custom TEXT,                       -- JSON custom field values
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (tournament_id, player_id)
);
CREATE INDEX participants_t ON participants(tournament_id);

CREATE TABLE stages (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  key TEXT NOT NULL,                 -- 'league', 'playoffs'
  name TEXT NOT NULL,
  type TEXT NOT NULL,                -- round_robin | bracket
  sort_order INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','completed')),
  config TEXT NOT NULL,              -- JSON stage config
  state TEXT,                        -- JSON resolved state (e.g. wildcard + pool order)
  UNIQUE (tournament_id, key)
);

CREATE TABLE matches (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  stage_id TEXT NOT NULL REFERENCES stages(id) ON DELETE CASCADE,
  bracket_key TEXT,                  -- e.g. 'QF1' for brackets
  round INTEGER NOT NULL DEFAULT 1,
  round_label TEXT,
  sequence INTEGER NOT NULL DEFAULT 0,
  participant_a TEXT REFERENCES participants(id),
  participant_b TEXT REFERENCES participants(id),
  source_a TEXT,                     -- JSON slot source for brackets
  source_b TEXT,
  best_of INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','scheduled','in_progress','completed','needs_resolution','cancelled','bye')),
  scheduled_at TEXT,
  schedule_confirmed INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  completed_at TEXT,
  room TEXT,
  title TEXT,
  cover_media_id TEXT,
  outcome TEXT,                      -- a_win | b_win | draw | a_forfeit_win | b_forfeit_win | abandoned
  winner TEXT REFERENCES participants(id),
  score_a REAL,
  score_b REAL,
  games_a INTEGER,
  games_b INTEGER,
  duration_minutes INTEGER,
  map_id TEXT,
  hero_a TEXT,
  hero_b TEXT,
  game_version TEXT,
  resolution_note TEXT,
  reported_by TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  calendar_sequence INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (stage_id, bracket_key)
);
CREATE INDEX matches_t ON matches(tournament_id, status);
CREATE INDEX matches_pa ON matches(participant_a);
CREATE INDEX matches_pb ON matches(participant_b);
CREATE INDEX matches_sched ON matches(scheduled_at);

CREATE TABLE match_games (             -- individual battles in a series
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game_number INTEGER NOT NULL,
  winner TEXT,                         -- 'a' | 'b' | 'draw'
  map_id TEXT,
  hero_a TEXT,
  hero_b TEXT,
  duration_minutes INTEGER,
  score_a REAL,
  score_b REAL,
  UNIQUE (match_id, game_number)
);

CREATE TABLE result_history (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  previous TEXT,                       -- JSON
  next TEXT,                           -- JSON
  changed_by TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE point_adjustments (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  stage_id TEXT REFERENCES stages(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  points REAL NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE availability (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('weekly','exception')),
  weekday INTEGER,                     -- 0=Sunday for weekly
  date TEXT,                           -- YYYY-MM-DD for exceptions
  start_time TEXT NOT NULL,            -- HH:MM local to player timezone
  end_time TEXT NOT NULL,
  available INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX availability_player ON availability(player_id);

CREATE TABLE player_status (           -- readiness / live presence per tournament
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('ready','playing','available','away')),
  match_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tournament_id, player_id)
);

CREATE TABLE media (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id),
  storage_key TEXT NOT NULL UNIQUE,
  original_filename TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  category TEXT NOT NULL,              -- image | video | replay | document | config | other
  variants TEXT,                       -- JSON {thumb:{key,size,w,h}, medium:{...}}
  caption TEXT,
  alt_text TEXT,
  tags TEXT,                           -- JSON array
  collection TEXT,
  sha256 TEXT,
  uploaded_by TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','deleted')),
  visibility TEXT NOT NULL DEFAULT 'inherit' CHECK (visibility IN ('inherit','public','community','private')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX media_status ON media(status, created_at);
CREATE INDEX media_sha ON media(sha256);

CREATE TABLE attachments (            -- media <-> entity relationships
  id TEXT PRIMARY KEY,
  media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,           -- match | match_game | tournament | player | faction | hero | map | game | post | showcase
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'gallery',-- gallery | attachment | showcase
  sort_order INTEGER NOT NULL DEFAULT 0,
  featured INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX attachments_entity ON attachments(entity_type, entity_id, sort_order);
CREATE INDEX attachments_media ON attachments(media_id);

CREATE TABLE notes (                  -- author-attributed notes on matches/games
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','comment')),
  body TEXT NOT NULL,                  -- sanitised markdown subset, rendered client-side as text
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX notes_entity ON notes(entity_type, entity_id, created_at);

CREATE TABLE reactions (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (entity_type, entity_id, user_id, emoji)
);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id),
  author_id TEXT NOT NULL REFERENCES users(id),
  tournament_id TEXT,
  body TEXT NOT NULL,
  featured INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'post' CHECK (kind IN ('post','announcement','showcase')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);

CREATE TABLE activity (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL,
  tournament_id TEXT,
  kind TEXT NOT NULL,
  actor_id TEXT,
  entity_type TEXT,
  entity_id TEXT,
  group_key TEXT,                      -- used to group bulk uploads into one entry
  data TEXT,                           -- JSON
  count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX activity_group ON activity(group_key) WHERE group_key IS NOT NULL;
CREATE INDEX activity_time ON activity(community_id, updated_at);

CREATE TABLE achievements (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  icon TEXT,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE player_achievements (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  achievement_id TEXT NOT NULL REFERENCES achievements(id),
  tournament_id TEXT,
  match_id TEXT,
  earned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (player_id, achievement_id, tournament_id)
);

-- Notifications ------------------------------------------------------------
CREATE TABLE notification_rules (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL,
  scope_type TEXT NOT NULL DEFAULT 'global' CHECK (scope_type IN ('global','game','tournament')),
  scope_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  trigger TEXT NOT NULL,
  offset_minutes INTEGER NOT NULL DEFAULT 0,   -- negative = before the event time
  recipients TEXT NOT NULL DEFAULT 'participants', -- participants | all_players | tournament_players | admins
  channels TEXT NOT NULL,                      -- JSON array: inbox, email, discord, push
  template_id TEXT,
  respect_quiet_hours INTEGER NOT NULL DEFAULT 1,
  expires_after_minutes INTEGER NOT NULL DEFAULT 60,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE notification_templates (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,                  -- plain text with {{variables}}
  discord TEXT,
  push_title TEXT,
  push_body TEXT
);

CREATE TABLE notification_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  channels TEXT NOT NULL DEFAULT '{"inbox":true,"email":true,"discord":true,"push":true}',
  categories TEXT NOT NULL DEFAULT '{}',
  quiet_start TEXT,                    -- HH:MM local
  quiet_end TEXT,
  muted_until TEXT,
  community_activity INTEGER NOT NULL DEFAULT 0,
  digest TEXT NOT NULL DEFAULT 'none'
);

CREATE TABLE events (                  -- transactional outbox
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL,
  tournament_id TEXT,
  type TEXT NOT NULL,
  entity_id TEXT,
  payload TEXT,
  occurred_at TEXT NOT NULL,
  processed_at TEXT,
  is_sandbox INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX events_pending ON events(processed_at, occurred_at);

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  rule_id TEXT,
  event_id TEXT,
  user_id TEXT,
  channel TEXT NOT NULL,
  trigger TEXT NOT NULL,
  match_id TEXT,
  tournament_id TEXT,
  due_at TEXT NOT NULL,
  expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','sent','failed','cancelled','skipped','expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  claimed_until TEXT,
  last_error TEXT,
  payload TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX deliveries_due ON deliveries(status, due_at);
CREATE INDEX deliveries_match ON deliveries(match_id, status);

CREATE TABLE inbox (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX inbox_user ON inbox(user_id, created_at);

CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_success_at TEXT,
  expired_at TEXT
);

-- Governance -----------------------------------------------------------------
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  community_id TEXT,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  before TEXT,
  after TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX audit_time ON audit_log(created_at);

CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  data TEXT NOT NULL,                  -- JSON export of tournament state
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX snapshots_t ON snapshots(tournament_id, created_at);
