/** Invitation links: 0 means "no limit", for both the number of uses and the expiry. */
export const NEVER_EXPIRES = '9999-12-31T23:59:59.999Z';
export const inviteExpiry = (days: number, now = Date.now()) => (days === 0 ? NEVER_EXPIRES : new Date(now + days * 86400_000).toISOString());
export const inviteNeverExpires = (expiresAt: string) => expiresAt >= '9999';
export const inviteUsedUp = (uses: number, maxUses: number) => maxUses !== 0 && uses >= maxUses;

/** Games a player competes in. null = never asked (treated as open to anything). */
export const playsGame = (games: string[] | null, gameId: string) => games === null || games.includes(gameId);

/** Places in a tournament, counted in people: a 2v2 limit of 4 teams is 8 people. */
export function capacity(entries: { isTeam: boolean }[], maxParticipants: number, teamSize: number) {
  const size = Math.max(1, teamSize);
  const used = entries.reduce((n, e) => n + (e.isTeam ? size : 1), 0);
  return { used, total: maxParticipants * size, left: Math.max(0, maxParticipants * size - used) };
}
