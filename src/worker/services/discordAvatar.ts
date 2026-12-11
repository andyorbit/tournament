import type { Env } from '../env';
import { HttpError, logError, first, newId, run } from '../lib/util';

/**
 * Copies a member's linked Discord avatar into R2 and sets it as their player avatar.
 * The fetch is restricted to Discord's CDN (no SSRF). With `onlyIfMissing`, a player who
 * already has an avatar keeps it.
 */
export async function importDiscordAvatar(env: Env, userId: string, opts: { onlyIfMissing?: boolean } = {}): Promise<string | null> {
  const row = await first<{ avatar_url: string | null; player_id: string | null; avatar_media_id: string | null; community_id: string }>(
    env.DB,
    `SELECT ai.avatar_url, p.id player_id, p.avatar_media_id, u.community_id
       FROM users u JOIN auth_identities ai ON ai.user_id = u.id AND ai.provider = 'discord'
       LEFT JOIN players p ON p.user_id = u.id WHERE u.id = ?`,
    userId,
  );
  if (!row?.player_id) throw new HttpError(400, 'no_player', 'No player profile to update');
  if (opts.onlyIfMissing && row.avatar_media_id) return null;
  if (!row.avatar_url || !row.avatar_url.startsWith('https://cdn.discordapp.com/')) throw new HttpError(400, 'no_avatar', 'No Discord avatar to import — link Discord first');
  const res = await fetch(row.avatar_url, { redirect: 'error' });
  if (!res.ok) throw new HttpError(502, 'fetch_failed', 'Could not download your Discord avatar');
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > 2e6 || !(buf[0] === 0x89 && buf[1] === 0x50)) throw new HttpError(400, 'bad_image', 'Unexpected avatar format');
  const id = newId('md_');
  const key = `${row.community_id}/discord/${id}`;
  await env.MEDIA.put(key, buf, { httpMetadata: { contentType: 'image/png' } });
  await run(env.DB, "INSERT INTO media (id, community_id, storage_key, original_filename, mime, size, width, height, category, uploaded_by, status) VALUES (?,?,?,?,?,?,256,256,'image',?,'ready')", id, row.community_id, key, 'discord-avatar.png', 'image/png', buf.length, userId);
  await run(env.DB, 'UPDATE players SET avatar_media_id = ? WHERE id = ?', id, row.player_id);
  return id;
}

/** Best effort: never let an avatar problem break sign-in. */
export const autoImportDiscordAvatar = (env: Env, userId: string) => importDiscordAvatar(env, userId, { onlyIfMissing: true }).catch((e) => {
    if (!(e instanceof HttpError)) logError('discord avatar', e); // having no Discord avatar is normal
    return null;
  });
