# Crucible — tournament & community portal

A self-hosted tournament site for a group of friends: leagues, playoff brackets, battle reports with screenshot galleries, a live tournament-night centre, notifications, history and a Hall of Fame. It runs entirely on Cloudflare's free tier (Workers + D1 + R2) and every game, rule and colour is configurable from the admin area. Dawn of War IV is the first configured game.

![Tournament home](docs/screenshots/01-tournament-home.jpg)

- **Live site:** https://tournament.andyorbit.workers.dev (deployed automatically from `main` by Cloudflare Workers Builds)
- **Status, test results, limitations and costs:** [docs/STATUS.md](docs/STATUS.md)
- **Administrator guide:** [docs/ADMIN-GUIDE.md](docs/ADMIN-GUIDE.md)
- **Screenshots:** [docs/screenshots](docs/screenshots)

## Architecture

| Layer | Choice |
| --- | --- |
| Frontend | React 19 + TypeScript (strict) + Vite, hand-built design system on CSS variables (`src/client`) |
| API | Hono on Cloudflare Workers (`src/worker`), Zod validation for every input |
| Domain engine | Pure TypeScript shared by server and browser (`src/shared/engine`): round robin, standings & tiebreakers, brackets/wildcards, scheduling, Elo |
| Data | Cloudflare D1 (SQLite) with migrations (`migrations/`) |
| Media | Cloudflare R2, streamed uploads, client-generated derivatives, private delivery through the Worker |
| Jobs | One Cron Trigger (every minute) → notification outbox dispatcher + housekeeping |
| Tests | Vitest (engine, security, API integration), Playwright (visual capture) |

The Worker serves both the API (`/api/*`, `/media/*`, `/cal/*`) and the static app. Cloudflare's default deploy command (`npx wrangler deploy`) runs the client build automatically via `build.command` in `wrangler.jsonc`, so no dashboard build settings are needed.

> Vite's official Cloudflare plugin was deliberately not used: with a plain Wrangler config the stock Workers Builds deploy command works unchanged, and local dev is simply `wrangler dev`.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars              # local secrets (never committed)
npm run db:migrate:local                    # create the local D1 database
npx wrangler dev --var ENVIRONMENT:development --var APP_URL:http://localhost:8787
```

Open http://localhost:8787. In development, emails are printed to the console instead of being sent.

**Load demonstration data** (development only — the endpoint refuses to run elsewhere):

```bash
curl -X POST -H "Origin: http://localhost:8787" http://localhost:8787/api/dev/seed
node scripts/seed-media.mjs                 # placeholder screenshots + avatars through the real upload API
```

Demo logins: `admin@example.test` / `player1@example.test` … `player6@example.test`, password `crucible-demo-pass`. Remove demo data any time from **Administration → Settings → Remove demo data**.

## Tests

```bash
npm run typecheck
npm test                                    # unit tests (engine + security)
API_BASE=http://localhost:8787 npx vitest run   # + 17 API/security integration tests against a seeded dev server
node scripts/screenshots.mjs                # visual capture of 25 pages (desktop/tablet/mobile) into docs/screenshots
```

## Deploying

Pushing to `main` deploys via Cloudflare Workers Builds. For a manual deploy: `npm run deploy` (applies D1 migrations then deploys). **New migrations must be applied before the code that needs them**: run `npm run db:migrate:remote` (or change the Workers Builds deploy command to `npm run deploy`).

Staging uses separate resources (`tournament-db-staging`, `tournament-media-staging`): `npm run deploy:staging` → https://tournament-staging.andyorbit.workers.dev.

**Rollback:** Cloudflare dashboard → Workers → tournament → Deployments → roll back, or `npx wrangler rollback`. Database changes are rolled back separately with D1 Time Travel (below).

### Create the first administrator

1. A one-time setup token is stored as the `BOOTSTRAP_TOKEN` Worker secret. To set or change it: `npx wrangler secret put BOOTSTRAP_TOKEN`.
2. Open the site — it redirects to `/setup` while no accounts exist. Enter the token, your name, email and password.
3. The owner account is created together with the Dawn of War IV game configuration, both six-player templates and the default notification rules. Setup can't run again once any account exists.

### Custom domain

Add a custom domain to the Worker in the Cloudflare dashboard (Workers → tournament → Settings → Domains & Routes), then change `APP_URL` in `wrangler.jsonc` (used for email links, OAuth callbacks and calendar feeds) and push. Don't use a hostname that already has DNS records you need.

## Configuring integrations

Everything below is optional; the site is fully usable with none of it. Unconfigured channels are reported as "not configured" in Administration → Overview, never as working.

### Discord

- **Webhooks (announcements, results, reminders with @mentions):** no secrets needed. In Discord: channel settings → Integrations → Webhooks → New → copy URL. Paste it in Administration → Tournaments → *your tournament* → Discord, and press **Send test**.
- **Voice rooms:** paste each voice channel's link next to Match Room 1/2/3 on the same tab.
- **Discord sign-in & account linking:** create an application at https://discord.com/developers/applications → OAuth2 → add redirect `https://tournament.andyorbit.workers.dev/api/auth/discord/callback`, then:
  ```bash
  npx wrangler secret put DISCORD_CLIENT_ID
  npx wrangler secret put DISCORD_CLIENT_SECRET
  ```
- **Bot slash commands** (`/standings`, `/ready` …): not implemented yet (see STATUS).

### Email

Uses Cloudflare Email Sending through a `send_email` binding named `EMAIL`. You need a domain on Cloudflare with Email Sending enabled. Then add to `wrangler.jsonc`:

```jsonc
"send_email": [{ "name": "EMAIL" }],
"vars": { "EMAIL_FROM": "tournament@yourdomain.example", ... }
```

Check Cloudflare's current Email Sending docs and plan limits. On restricted plans Cloudflare may only deliver to addresses verified on your Cloudflare account; that is separate from the site's own email verification, and the site never bypasses it. Delivery errors appear in Administration → Notifications → Delivery history. Without email, use password or Discord sign-in.

### Web Push

The PWA (manifest, service worker, install support) is in place, but sending Web Push isn't implemented yet, so the push channel reports "not available".

## Adding a completely different game

Administration → Games → Add game. Set the terminology (e.g. "Faction" → "Civilisation", "Commander" → "Leader"), turn off concepts the game doesn't have (factions, heroes, maps, scores), add its factions/heroes/maps with icons and images, optionally give it its own theme, and save a tournament template. The tournament wizard then offers it. No code changes are needed.

## Backups and restore

- **Database:** D1 Time Travel keeps 30 days of history. Get a bookmark with `npx wrangler d1 time-travel info tournament-db --timestamp=2026-12-03T12:00:00Z`, restore with `npx wrangler d1 time-travel restore tournament-db --bookmark=<bookmark>`. Full SQL dump: `npx wrangler d1 export tournament-db --remote --output=backup.sql`.
- **Per tournament:** Admin → tournament → Data & recovery → JSON export (schema-versioned, no secrets). Import previews before writing and always creates a *new* tournament, so ids can't collide. Snapshots are taken automatically before every destructive action and can be restored in place without re-sending notifications.
- **Media:** download the inventory (Admin → Media library → Inventory CSV), then run `node scripts/backup-media.mjs media-inventory.csv backups/` to copy every original from R2. Database and media are backed up separately.
- **Full restore into a new environment:** create a new D1 database and R2 bucket, put their names/ids in `wrangler.jsonc`, `wrangler d1 execute <db> --remote --file=backup.sql`, upload media back with `wrangler r2 object put <bucket>/<storage_key> --file=…` (keys are in the inventory), set secrets, deploy.

## Project layout

```
migrations/          D1 schema
src/shared/          engine (round robin, standings, brackets, time, Elo), schemas, defaults, templates
src/worker/          Hono API: routes/, services/ (tournament, notify, stats, bootstrap), lib/ (auth, session, crypto, rate limits, audit)
src/client/          React app: pages/, pages/admin/, components/, styles/
public/              generated original artwork (scripts/gen-art.mjs), manifest, service worker, security headers
scripts/             art generator, demo media seeding, screenshots, media backup
tests/               unit, security and integration tests
docs/                status, admin guide, screenshots
```
