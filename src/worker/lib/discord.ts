import type { Env } from '../env';

/** Discord's address. Local development can point this at a stand-in server (DISCORD_API) for testing. */
export const discordUrl = (env: Env, url: string) => (env.ENVIRONMENT === 'development' && env.DISCORD_API ? url.replace(/^https:\/\/discord\.com/, env.DISCORD_API) : url);
