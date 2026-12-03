import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { HttpError, first } from './util';

/**
 * Read access. Private communities require a signed-in member for everything.
 * "public_view" lets anonymous visitors read tournaments marked public; community-only
 * tournaments, profiles marked community/private and attachments inherit those rules.
 */
export async function requireView(c: Context<AppEnv>, opts: { tournamentVisibility?: string; profileVisibility?: string } = {}) {
  const u = c.get('user');
  if (u) {
    if (opts.profileVisibility === 'private') return 'restricted';
    return 'member';
  }
  const community = await first<{ access_mode: string }>(c.env.DB, 'SELECT access_mode FROM communities WHERE id = ?', c.get('communityId'));
  const mode = community?.access_mode ?? 'private';
  if (mode === 'private') throw new HttpError(401, 'unauthenticated', 'Please sign in');
  if (opts.tournamentVisibility && opts.tournamentVisibility !== 'public') throw new HttpError(401, 'unauthenticated', 'Please sign in to view this tournament');
  if (opts.profileVisibility && opts.profileVisibility !== 'public') throw new HttpError(401, 'unauthenticated', 'Please sign in to view this profile');
  return 'anonymous';
}
