import { newId, run } from './util';

export async function audit(db: D1Database, communityId: string | null, actorId: string | null, action: string, entityType: string | null, entityId: string | null, before?: unknown, after?: unknown) {
  await run(
    db,
    'INSERT INTO audit_log (id,community_id,actor_id,action,entity_type,entity_id,before,after) VALUES (?,?,?,?,?,?,?,?)',
    newId('aud_'),
    communityId,
    actorId,
    action,
    entityType,
    entityId,
    before === undefined ? null : JSON.stringify(before),
    after === undefined ? null : JSON.stringify(after),
  );
}

/** Record grouped activity: repeated items with the same group key bump a counter instead of flooding the feed. */
export async function activity(
  db: D1Database,
  a: { communityId: string; tournamentId?: string | null; kind: string; actorId?: string | null; entityType?: string; entityId?: string; data?: unknown; groupKey?: string },
) {
  const now = new Date().toISOString();
  if (a.groupKey) {
    await run(
      db,
      `INSERT INTO activity (id,community_id,tournament_id,kind,actor_id,entity_type,entity_id,group_key,data,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(group_key) WHERE group_key IS NOT NULL DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`,
      newId('act_'),
      a.communityId,
      a.tournamentId ?? null,
      a.kind,
      a.actorId ?? null,
      a.entityType ?? null,
      a.entityId ?? null,
      a.groupKey,
      JSON.stringify(a.data ?? {}),
      now,
      now,
    );
  } else {
    await run(
      db,
      'INSERT INTO activity (id,community_id,tournament_id,kind,actor_id,entity_type,entity_id,data,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      newId('act_'),
      a.communityId,
      a.tournamentId ?? null,
      a.kind,
      a.actorId ?? null,
      a.entityType ?? null,
      a.entityId ?? null,
      JSON.stringify(a.data ?? {}),
      now,
      now,
    );
  }
}
