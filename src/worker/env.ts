export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  ASSETS: Fetcher;
  /** Optional Cloudflare Email Sending binding (send_email). Absent until configured. */
  EMAIL?: { send: (msg: unknown) => Promise<unknown> };
  ENVIRONMENT: 'development' | 'staging' | 'production';
  APP_URL: string;
  EMAIL_FROM?: string;
  BOOTSTRAP_TOKEN?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_PUBLIC_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
}

export type Role = 'owner' | 'admin' | 'moderator' | 'player' | 'spectator';

export interface SessionUser {
  id: string;
  communityId: string;
  role: Role;
  email: string | null;
  emailVerified: boolean;
  timezone: string;
  playerId: string | null;
  displayName: string;
  sessionId: string;
}

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser | null; communityId: string } };
