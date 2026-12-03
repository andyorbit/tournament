// Development only: renders clearly-labelled placeholder "screenshots" and avatars with Playwright
// and uploads them through the real upload API (exercising the full media pipeline).
// Usage: node scripts/seed-media.mjs [baseUrl]
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://localhost:8787';
const scenes = ['battlefield', 'ruin', 'victory', 'frost', 'necro', 'forge'];
const svg = (n) => readFileSync(new URL(`../public/art/${n}.svg`, import.meta.url), 'utf8');

const browser = await chromium.launch();
const render = await browser.newPage({ viewport: { width: 1600, height: 900 } });

async function screenshot(i) {
  const scene = scenes[i % scenes.length];
  const units = Array.from({ length: 14 }, (_, k) => `<div class="u" style="left:${(k * 97 + i * 53) % 1400 + 80}px;top:${(k * 61 + i * 37) % 260 + 470}px;background:${k % 2 ? '#3b6db3' : '#b3412e'}"></div>`).join('');
  await render.setContent(`<!doctype html><html><body style="margin:0;width:1600px;height:900px;overflow:hidden;font-family:Arial">
    <div style="position:absolute;inset:0;transform:scale(${1.1 + (i % 3) * 0.15});transform-origin:${30 + (i * 17) % 40}% 60%">${svg(scene)}</div>
    <style>.u{position:absolute;width:14px;height:14px;border:2px solid #000;border-radius:50%;box-shadow:0 0 8px #fff8}</style>${units}
    <div style="position:absolute;left:0;right:0;bottom:0;height:120px;background:linear-gradient(#0000,#000c);"></div>
    <div style="position:absolute;left:16px;bottom:16px;width:180px;height:180px;background:#0b0d0ecc;border:2px solid #8c6a3c"><div style="position:absolute;left:${40 + i * 7}px;top:${60 + i * 5}px;width:10px;height:10px;background:#c9a24a"></div></div>
    <div style="position:absolute;right:16px;top:12px;color:#ece6d8;font:600 18px Arial;background:#000a;padding:6px 10px">Requisition ${900 + i * 37} · Power ${120 + i * 11}</div>
    <div style="position:absolute;left:220px;bottom:20px;color:#ffffffb0;font:12px Arial">DEMO PLACEHOLDER — not a real game screenshot</div>
  </body></html>`);
  return render.screenshot({ type: 'png' });
}

async function portrait(name, colour) {
  await render.setViewportSize({ width: 512, height: 512 });
  await render.setContent(`<!doctype html><html><body style="margin:0;width:512px;height:512px;background:radial-gradient(circle at 50% 35%, ${colour}, #0b0b0c 75%);display:grid;place-items:center;font-family:Georgia">
    <div style="font-size:240px;color:#f3dc9a;text-shadow:0 6px 30px #000;font-weight:700">${name[0]}</div></body></html>`);
  const b = await render.screenshot({ type: 'png' });
  await render.setViewportSize({ width: 1600, height: 900 });
  return b;
}

const page = await browser.newPage();
await page.goto(`${BASE}/login`);
const login = await page.evaluate(async () => (await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.test', password: 'crucible-demo-pass' }) })).status);
if (login !== 200) throw new Error(`login failed ${login}`);

// Upload helper runs in the browser (same origin, session cookie, real API).
await page.exposeFunction('noop', () => {});
async function upload(buf, filename, entityType, entityId, role, caption) {
  return page.evaluate(
    async ({ b64, filename, entityType, entityId, role, caption }) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bin], { type: 'image/png' });
      const bmp = await createImageBitmap(blob);
      const j = (r) => r.json();
      const post = (u, body) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(j);
      const r = await post('/api/uploads', { filename, size: blob.size, mime: 'image/png', entityType, entityId, role, width: bmp.width, height: bmp.height, caption });
      if (!r.uploadUrl) throw new Error(JSON.stringify(r));
      const put = await fetch(r.uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: blob });
      if (!put.ok) throw new Error(await put.text());
      for (const [name, w] of [['thumb', 480], ['medium', 1600]]) {
        const s = Math.min(1, w / bmp.width);
        const c = new OffscreenCanvas(Math.round(bmp.width * s), Math.round(bmp.height * s));
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        const v = await c.convertToBlob({ type: 'image/webp', quality: 0.85 });
        await fetch(`${r.uploadUrl}/variant/${name}`, { method: 'PUT', headers: { 'content-type': v.type, 'x-width': String(c.width), 'x-height': String(c.height) }, body: v });
      }
      return post(`${r.uploadUrl}/complete`, {});
    },
    { b64: buf.toString('base64'), filename, entityType, entityId, role, caption },
  );
}

const ts = await page.evaluate(async () => (await (await fetch('/api/tournaments')).json()).tournaments);
let shot = 0;
for (const t of ts) {
  const d = await page.evaluate(async (slug) => (await fetch(`/api/tournaments/${slug}`)).json(), t.slug);
  // Avatars once
  if (shot === 0) {
    for (const p of d.participants) {
      const buf = await portrait(p.display_name, p.faction_colour ?? '#555');
      await upload(buf, `${p.display_name}.png`, 'player', p.player_id, 'avatar');
    }
  }
  const done = d.matches.filter((m) => m.status === 'completed');
  const pick = t.status === 'completed' ? done.filter((m) => m.bracket_key || m.round <= 2) : done.slice(0, 4);
  for (const m of pick) {
    const n = m.bracket_key === 'F' ? 4 : 2;
    for (let k = 0; k < n; k++) {
      await upload(await screenshot(shot++), `battle-${shot}.png`, 'match', m.id, 'gallery', k === 0 ? 'Opening engagement (demo placeholder)' : 'The decisive push (demo placeholder)');
    }
  }
}
console.log(`Uploaded ${shot} demo screenshots and avatars`);
await browser.close();
