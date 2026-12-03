// Captures screenshots of key pages for visual QA. Usage: node scripts/screenshots.mjs [baseUrl] [outDir] [only]
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://localhost:8787';
const OUT = process.argv[3] ?? 'docs/screenshots';
const ONLY = process.argv[4];
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
async function session(email, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.evaluate(async (email) => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'crucible-demo-pass' }) }), email);
  return page;
}
const errors = [];
async function shot(page, path, name, { full = true, wait } = {}) {
  if (ONLY && !name.includes(ONLY)) return;
  page.removeAllListeners('pageerror');
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  if (wait) await wait(page);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 80, fullPage: full });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  if (overflow) errors.push(`${name}: horizontal overflow`);
}

const desk = { width: 1440, height: 900 };
const p = await session('player1@example.test', desk);
const ts = await p.evaluate(async () => (await (await fetch('/api/tournaments')).json()).tournaments);
const live = ts.find((t) => t.status === 'active');
const done = ts.find((t) => t.status === 'completed');
const det = await p.evaluate(async (s) => (await fetch(`/api/tournaments/${s}`)).json(), done.slug);
const final = det.matches.find((m) => m.bracket_key === 'F');
const ldet = await p.evaluate(async (s) => (await fetch(`/api/tournaments/${s}`)).json(), live.slug);
const upcoming = ldet.matches.find((m) => m.status === 'scheduled');
const player = det.participants[0].player_id;

await shot(p, `/t/${live.slug}`, '01-tournament-home');
await shot(p, '/dashboard', '02-dashboard');
await shot(p, `/t/${live.slug}/standings`, '03-standings');
await shot(p, `/t/${done.slug}/playoffs`, '04-playoffs');
await shot(p, `/matches/${upcoming.id}`, '05-upcoming-match');
await shot(p, `/matches/${final.id}`, '06-battle-report');
await shot(p, `/matches/${final.id}`, '07-gallery-lightbox', { full: false, wait: async (pg) => { await pg.click('.gallery .shot'); } });
await shot(p, `/players/${player}`, '08-player-profile');
await shot(p, `/t/${live.slug}/live`, '09-live-centre');
await shot(p, '/hall-of-fame', '10-hall-of-fame');
await shot(p, '/notifications', '11-notifications');
await shot(p, `/t/${live.slug}/fixtures`, '12-fixtures');
await shot(p, '/archive', '13-archive');
await shot(p, '/community', '14-community');

const a = await session('admin@example.test', desk);
await shot(a, '/admin', '20-admin-dashboard');
await shot(a, '/admin/tournaments/new', '21-tournament-creator', { wait: async (pg) => { await pg.waitForSelector('text=Template'); } });
const games = await a.evaluate(async () => (await (await fetch('/api/games')).json()).games);
await shot(a, `/admin/games/${games[0].id}`, '22-game-configuration');
await shot(a, '/admin/branding', '23-appearance-editor');
await shot(a, '/admin/notifications', '24-notification-rules');
await shot(a, `/admin/tournaments/${live.id}`, '25-tournament-manage');

const m = await session('player1@example.test', { width: 390, height: 844 });
await shot(m, '/dashboard', '30-mobile-dashboard');
await shot(m, `/t/${live.slug}/standings`, '31-mobile-standings');
await shot(m, `/matches/${final.id}`, '32-mobile-battle-report');
await shot(m, `/t/${done.slug}/playoffs`, '33-mobile-playoffs');
const t = await session('player1@example.test', { width: 820, height: 1180 });
await shot(t, `/t/${live.slug}`, '40-tablet-home');

await browser.close();
console.log(errors.length ? `Issues:\n${errors.join('\n')}` : 'No page errors or overflow detected');
