import { DEFAULT_THEME, DOW4_SEED, defaultTournamentConfig, topTwoByeConfig } from '../../shared/defaults';
import { first, newId, run } from '../lib/util';
import { seedDefaultRules } from './notify';

export async function ensureCommunity(db: D1Database): Promise<string> {
  const c = await first<{ id: string }>(db, 'SELECT id FROM communities ORDER BY created_at LIMIT 1');
  if (c) return c.id;
  const id = newId('c_');
  await run(db, "INSERT INTO communities (id, slug, name, access_mode) VALUES (?, 'main', 'Crucible', 'private')", id);
  await run(db, "INSERT OR IGNORE INTO site_config (key, value) VALUES ('theme', ?)", JSON.stringify(DEFAULT_THEME));
  await run(
    db,
    "INSERT OR IGNORE INTO site_config (key, value) VALUES ('limits', ?)",
    JSON.stringify({ imageMaxBytes: 25 * 1024 ** 2, attachmentMaxBytes: 50 * 1024 ** 2, videoMaxBytes: 95 * 1024 ** 2, videoEnabled: false, playerQuotaBytes: 2 * 1024 ** 3, storageWarnBytes: 8 * 1024 ** 3 }),
  );
  await run(db, "INSERT OR IGNORE INTO site_config (key, value) VALUES ('privacy', ?)", JSON.stringify({ terms: DEFAULT_TERMS }));
  await seedDefaultRules(db, id);
  await seedAchievements(db);
  return id;
}

const DEFAULT_TERMS = `This is a private community site for friends who play games together.

What we store: your display name, profile details you choose to add, your email address (private — only used to sign you in and send the notifications you allow), your Discord identity if you link it, match results, and the images and files you upload.

Why: to run tournaments, keep a history of past competitions, and send reminders.

Your control: you can edit or remove your profile and uploads, export your data, and delete your account at any time from your profile. Completed tournament results are kept for the history of the community, but on deletion your name is replaced with "Former player".

No advertising, no tracking.`;

export async function seedAchievements(db: D1Database) {
  const list = [
    ['first_victory', 'First Blood', 'Win your first match.', 'sword'],
    ['undefeated_league', 'Unbroken', 'Finish a league stage without a loss.', 'shield'],
    ['win_streak', 'Relentless', 'Win three matches in a row.', 'flame'],
    ['champion', 'Champion', 'Win a tournament.', 'crown'],
    ['giant_killer', 'Giant Killer', 'Beat the top seed in a playoff match.', 'skull'],
    ['faction_specialist', 'Faction Specialist', 'Win five matches with the same faction.', 'banner'],
    ['fastest_victory', 'Lightning Strike', 'Hold the fastest recorded victory.', 'bolt'],
  ];
  for (const [key, name, description, icon] of list) {
    await run(db, 'INSERT OR IGNORE INTO achievements (id, key, name, description, icon) VALUES (?,?,?,?,?)', newId('ach_'), key, name, description, icon);
  }
}

/** Create the Dawn of War IV game configuration and its templates if no games exist. */
export async function ensureDefaultGame(db: D1Database, communityId: string): Promise<string> {
  const g = await first<{ id: string }>(db, 'SELECT id FROM games WHERE community_id = ? ORDER BY created_at LIMIT 1', communityId);
  if (g) return g.id;
  const gameId = newId('g_');
  const s = DOW4_SEED;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare('INSERT INTO games (id,community_id,slug,name,description,genre,terminology,features,match_types) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(gameId, communityId, s.slug, s.name, s.description, s.genre, JSON.stringify(s.terminology), JSON.stringify({ factions: true, heroes: true, maps: true, score: true }), JSON.stringify(['1v1', '2v2', '3v3'])),
  ];
  s.factions.forEach((f, i) => {
    const fid = newId('f_');
    stmts.push(db.prepare('INSERT INTO factions (id,game_id,name,short_name,colour,icon_preset,sort_order,verified) VALUES (?,?,?,?,?,?,?,1)').bind(fid, gameId, f.name, f.short, f.colour, f.preset, i));
    f.heroes.forEach((h, j) => stmts.push(db.prepare('INSERT INTO heroes (id,game_id,faction_id,name,sort_order,verified) VALUES (?,?,?,?,?,1)').bind(newId('h_'), gameId, fid, h, j)));
  });
  s.maps.forEach((m, i) => stmts.push(db.prepare("INSERT INTO maps (id,game_id,name,players,sort_order,verified) VALUES (?,?,?,'1v1',?,0)").bind(newId('map_'), gameId, m, i)));
  stmts.push(
    db.prepare('INSERT INTO tournament_templates (id,community_id,game_id,name,description,config) VALUES (?,?,?,?,?,?)').bind(newId('tt_'), communityId, gameId, 'Six-player league + wildcard playoffs', '15-match round robin, then 1v6 / 2v5 / 3v4 quarter-finals with a best-ranked-loser wildcard, semi-finals and a Grand Final. 21 matches.', JSON.stringify(defaultTournamentConfig())),
    db.prepare('INSERT INTO tournament_templates (id,community_id,game_id,name,description,config) VALUES (?,?,?,?,?,?)').bind(newId('tt_'), communityId, gameId, 'Six-player league + top-two byes', '15-match round robin; top two go straight to the semi-finals, 3v6 and 4v5 qualifiers. 20 matches.', JSON.stringify(topTwoByeConfig())),
  );
  await db.batch(stmts);
  return gameId;
}
