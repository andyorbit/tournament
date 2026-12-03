// Generates the original placeholder artwork in public/art. Deterministic (seeded).
// Run: node scripts/gen-art.mjs
import { writeFileSync, mkdirSync } from 'node:fs';

const out = new URL('../public/art/', import.meta.url);
mkdirSync(out, { recursive: true });

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Gothic skyline: towers with pointed spires, flying buttresses and broken tops. */
function skyline(r, { w, base, minH, maxH, density, broken = 0.25 }) {
  let d = `M0 ${base}`;
  let x = 0;
  while (x < w) {
    const tw = 18 + r() * 60 * density;
    const h = minH + r() * (maxH - minH);
    const top = base - h;
    d += ` L${x.toFixed(1)} ${base} L${x.toFixed(1)} ${(top + h * 0.15).toFixed(1)}`;
    if (r() < broken) {
      // ruined, jagged top
      const steps = 3 + Math.floor(r() * 4);
      for (let i = 0; i <= steps; i++) d += ` L${(x + (tw * i) / steps).toFixed(1)} ${(top + r() * h * 0.25).toFixed(1)}`;
    } else {
      // pinnacles + spire
      d += ` L${(x + tw * 0.1).toFixed(1)} ${(top + h * 0.08).toFixed(1)} L${(x + tw * 0.2).toFixed(1)} ${(top + h * 0.15).toFixed(1)}`;
      d += ` L${(x + tw / 2).toFixed(1)} ${(top - h * (0.25 + r() * 0.5)).toFixed(1)}`;
      d += ` L${(x + tw * 0.8).toFixed(1)} ${(top + h * 0.15).toFixed(1)} L${(x + tw * 0.9).toFixed(1)} ${(top + h * 0.08).toFixed(1)}`;
    }
    d += ` L${(x + tw).toFixed(1)} ${(top + h * 0.15).toFixed(1)} L${(x + tw).toFixed(1)} ${base}`;
    // buttress gap
    const gap = r() * 40 * density;
    if (r() < 0.5) d += ` L${(x + tw + gap / 2).toFixed(1)} ${(base - h * 0.35).toFixed(1)}`;
    x += tw + gap;
  }
  return d + ` L${w} ${base} L${w} ${base + 400} L0 ${base + 400} Z`;
}

function ridge(r, { w, base, amp }) {
  let d = `M0 ${base}`;
  for (let x = 0; x <= w; x += 40) d += ` L${x} ${(base - Math.sin(x / 210) * amp - r() * amp * 0.6).toFixed(1)}`;
  return d + ` L${w} ${base + 500} L0 ${base + 500} Z`;
}

function embers(r, n, w, h, colour) {
  let s = '';
  for (let i = 0; i < n; i++) {
    const x = r() * w;
    const y = h * 0.25 + r() * h * 0.75;
    const rad = 0.6 + r() * 2.2;
    s += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${rad.toFixed(1)}" fill="${colour}" opacity="${(0.3 + r() * 0.7).toFixed(2)}"/>`;
  }
  return s;
}

function smoke(r, n, w, h, colour, op) {
  let s = '';
  for (let i = 0; i < n; i++) s += `<ellipse cx="${(r() * w).toFixed(0)}" cy="${(h * 0.2 + r() * h * 0.5).toFixed(0)}" rx="${(120 + r() * 320).toFixed(0)}" ry="${(30 + r() * 90).toFixed(0)}" fill="${colour}" opacity="${(op * (0.4 + r() * 0.6)).toFixed(2)}"/>`;
  return s;
}

function scene({ seed, w = 1600, h = 760, sky, horizon, glow, glowAt = [0.62, 0.7], ember = '#ffb15c', far, mid, near, extra = '', beams = true }) {
  const r = rng(seed);
  const beam = beams
    ? `<g opacity="0.18" filter="url(#b8)">${[0, 1, 2].map((i) => `<polygon points="${w * (0.2 + i * 0.25)},0 ${w * (0.24 + i * 0.25)},0 ${w * (0.36 + i * 0.22)},${h} ${w * (0.28 + i * 0.22)},${h}" fill="${glow}"/>`).join('')}</g>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset=".55" stop-color="${sky[1]}"/><stop offset="1" stop-color="${sky[2]}"/></linearGradient>
<radialGradient id="glow" cx="${glowAt[0]}" cy="${glowAt[1]}" r=".55"><stop offset="0" stop-color="${glow}" stop-opacity=".75"/><stop offset=".45" stop-color="${glow}" stop-opacity=".18"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>
<linearGradient id="haze" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${horizon}" stop-opacity="0"/><stop offset="1" stop-color="${horizon}" stop-opacity=".55"/></linearGradient>
<filter id="b30"><feGaussianBlur stdDeviation="30"/></filter>
<filter id="b8"><feGaussianBlur stdDeviation="8"/></filter>
<filter id="b2"><feGaussianBlur stdDeviation="1.6"/></filter>
<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="${seed}"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .09 0"/></filter>
</defs>
<rect width="${w}" height="${h}" fill="url(#sky)"/>
<rect width="${w}" height="${h}" fill="url(#glow)"/>
<g filter="url(#b30)">${smoke(r, 14, w, h, '#000', 0.55)}${smoke(r, 6, w, h, glow, 0.12)}</g>
${beam}
<path d="${skyline(r, { w, base: h * 0.7, minH: 80, maxH: 260, density: 1.2, broken: 0.2 })}" fill="${far}"/>
<rect y="${h * 0.35}" width="${w}" height="${h * 0.4}" fill="url(#haze)"/>
<path d="${skyline(r, { w, base: h * 0.8, minH: 40, maxH: 170, density: 2, broken: 0.55 })}" fill="${mid}"/>
<g filter="url(#b2)">${embers(r, 70, w, h, ember)}</g>
${extra}
<path d="${ridge(r, { w, base: h * 0.9, amp: 22 })}" fill="${near}"/>
<rect width="${w}" height="${h}" filter="url(#grain)"/>
</svg>`;
}

const scenes = {
  battlefield: scene({ seed: 7, sky: ['#0b0908', '#2a1710', '#120c09'], horizon: '#4a2412', glow: '#ff6a1f', far: '#1c1311', mid: '#0f0b0a', near: '#070606' }),
  ruin: scene({ seed: 19, sky: ['#08090b', '#161a20', '#0b0c0f'], horizon: '#1f2a33', glow: '#5a7fa0', ember: '#9fc3e0', far: '#13171c', mid: '#0c0f12', near: '#060708', beams: false }),
  victory: scene({ seed: 31, sky: ['#120d05', '#3d2a0e', '#140e06'], horizon: '#6b4a15', glow: '#ffcf5a', glowAt: [0.5, 0.55], ember: '#ffe39a', far: '#21180d', mid: '#140f08', near: '#080604' }),
  frost: scene({ seed: 43, sky: ['#070b10', '#1a2a38', '#0a1016'], horizon: '#3a5a72', glow: '#8fd0ff', glowAt: [0.35, 0.62], ember: '#d8f1ff', far: '#142029', mid: '#0b1218', near: '#05080b' }),
  necro: scene({ seed: 57, sky: ['#050a08', '#10241b', '#07100c'], horizon: '#1d4a36', glow: '#3dffb0', glowAt: [0.7, 0.66], ember: '#9dffd6', far: '#0f1c16', mid: '#09120e', near: '#040806' }),
  forge: scene({ seed: 71, sky: ['#0d0606', '#3a1210', '#120808'], horizon: '#6b1f14', glow: '#ff3b1f', glowAt: [0.4, 0.72], ember: '#ffa07a', far: '#1e0f0d', mid: '#120908', near: '#070404' }),
};
for (const [name, svg] of Object.entries(scenes)) writeFileSync(new URL(`${name}.svg`, out), svg);

// ---- Emblems (original designs) ----
const gold = `<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3dc9a"/><stop offset=".45" stop-color="#c9a24a"/><stop offset="1" stop-color="#7a5a24"/></linearGradient>`;

writeFileSync(
  new URL('crest.svg', out),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs>${gold}</defs>
<g fill="none" stroke="url(#g)" stroke-width="3.5" stroke-linejoin="round">
<path d="M60 6 L104 22 L100 70 C96 92 80 106 60 114 C40 106 24 92 20 70 L16 22 Z"/>
<path d="M60 16 L94 28 L91 68 C88 86 76 97 60 104 C44 97 32 86 29 68 L26 28 Z" stroke-width="1.5" opacity=".6"/>
</g>
<path d="M40 44 h40 l-6 30 c-2 8 -8 12 -14 12 s-12 -4 -14 -12 Z" fill="url(#g)"/>
<path d="M60 22 c6 8 -4 10 2 18 c-8 -2 -10 -8 -6 -12 c-6 4 -6 10 -2 14 c-6 -2 -8 -10 6 -20 Z" fill="#ff8a3a"/>
<rect x="50" y="86" width="20" height="5" fill="url(#g)"/><rect x="44" y="92" width="32" height="5" fill="url(#g)"/>
</svg>`,
);

writeFileSync(
  new URL('trophy.svg', out),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 140"><defs>${gold}<radialGradient id="r" cx=".5" cy=".35" r=".6"><stop offset="0" stop-color="#ffe9a8" stop-opacity=".55"/><stop offset="1" stop-color="#ffe9a8" stop-opacity="0"/></radialGradient></defs>
<circle cx="60" cy="50" r="58" fill="url(#r)"/>
<path d="M30 14 h60 v18 c0 26 -12 42 -30 46 c-18 -4 -30 -20 -30 -46 Z" fill="url(#g)"/>
<path d="M30 22 h-14 c0 18 8 28 18 30 M90 22 h14 c0 18 -8 28 -18 30" fill="none" stroke="url(#g)" stroke-width="5"/>
<rect x="54" y="78" width="12" height="22" fill="url(#g)"/><path d="M36 100 h48 l6 16 h-60 Z" fill="url(#g)"/><rect x="26" y="116" width="68" height="10" fill="#5a4019"/>
<path d="M60 26 l5 10 11 2 -8 8 2 11 -10 -5 -10 5 2 -11 -8 -8 11 -2 Z" fill="#fff4cf" opacity=".85"/>
</svg>`,
);

writeFileSync(
  new URL('avatar.svg', out),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a2622"/><stop offset="1" stop-color="#121110"/></linearGradient>${gold}</defs>
<rect width="100" height="100" fill="url(#bg)"/>
<path d="M50 18 c14 0 22 10 22 24 c0 8 -3 14 -7 18 l3 10 c10 3 18 9 22 18 v12 h-80 v-12 c4 -9 12 -15 22 -18 l3 -10 c-4 -4 -7 -10 -7 -18 c0 -14 8 -24 22 -24 Z" fill="#3a352f"/>
<path d="M33 40 h34 l-3 8 h-28 Z" fill="url(#g)" opacity=".8"/>
</svg>`,
);
console.log('Art written to public/art');
