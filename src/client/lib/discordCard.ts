/**
 * Draws shareable "picture cards" (fixtures, results, standings, playoffs) on a canvas in the
 * browser, using the site's own fonts, colours, art, player portraits and faction emblems.
 * The PNG is posted to Discord by the Worker. Images must be same-origin (or data: URLs).
 */

export interface CardFaction {
  name: string;
  colour: string;
  icon?: string | null; // URL or data: URL of the emblem
}

export interface CardSide {
  name: string;
  colour: string;
  avatar?: string | null; // URL
  faction?: CardFaction | null;
  /** 2v2: the team's two players; their portraits share the frame, split diagonally. */
  members?: { name: string; colour: string; avatar?: string | null; faction?: CardFaction | null }[] | null;
}

export interface CardTile {
  label?: string;
  a: CardSide;
  b: CardSide;
  /** Winner side, 'draw', or null (abandoned). Absent when not yet played. */
  result?: { winner: 'a' | 'b' | 'draw' | null; centre: string; note?: string } | null;
  when?: string | null;
}

export interface CardGroup {
  /** Caption and big text in the box at the left; leave both empty for no box. */
  caption: string;
  big: string;
  tiles: CardTile[];
}

export interface CardStandingRow {
  pos: number;
  name: string;
  colour: string;
  avatar?: string | null;
  faction?: CardFaction | null;
  members?: CardSide['members'];
  played: number;
  won: number;
  drawn: number;
  lost: number;
  points: number;
  diff?: number;
  form: ('W' | 'D' | 'L')[];
  tied?: boolean;
}

export interface CardSpec {
  kicker: string;
  title: string;
  subtitle: string;
  stamp?: { big: string; small?: string } | null;
  roster?: (CardSide & { seed: number })[] | null;
  groups: CardGroup[];
  /** A single result shown large at the top (result cards). */
  hero?: { a: CardSide; b: CardSide; result: NonNullable<CardTile['result']>; headline: string; lines: string[] } | null;
  standings?: { rows: CardStandingRow[]; qualifyCount?: number; title?: string } | null;
  footerLeft?: string;
  footerRight?: string;
  colours: { primary: string; accent: string; bg: string; surface: string; text: string; muted: string };
  heroArt?: string | null;
  logo?: string | null;
}

export const PLAYER_PALETTE = ['#3b6db3', '#c9a24a', '#b3412e', '#3fbf8f', '#9b59d0', '#d07a2f', '#4fb3c9', '#c94f8a', '#8fb33f', '#7a7ad0'];

const W = 1200;
const PAD = 48;
const HEAD = 'Cinzel';
const BODY = "'Barlow Condensed'";
const SILVER = '#c9d1d9';

type Ctx = CanvasRenderingContext2D;
type Images = Map<string, HTMLImageElement | null>;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
async function loadAll(urls: (string | null | undefined)[]): Promise<Images> {
  const uniq = [...new Set(urls.filter((u): u is string => !!u))];
  const loaded = await Promise.all(uniq.map(loadImage));
  return new Map(uniq.map((u, i) => [u, loaded[i]]));
}

function hexA(hex: string, a: number) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function mix(hex: string, with_: string, t: number) {
  const p = (x: string) => {
    const n = parseInt(x.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [a, b] = [p(hex), p(with_)];
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

function spaced(ctx: Ctx, text: string, x: number, y: number, spacing: number, align: 'left' | 'center' | 'right' = 'left') {
  const width = measureSpaced(ctx, text, spacing);
  let cx = align === 'left' ? x : align === 'center' ? x - width / 2 : x - width;
  const saved = ctx.textAlign;
  ctx.textAlign = 'left';
  for (const ch of text) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + spacing;
  }
  ctx.textAlign = saved;
  return width;
}
function measureSpaced(ctx: Ctx, text: string, spacing: number) {
  let w = 0;
  for (const ch of text) w += ctx.measureText(ch).width + spacing;
  return Math.max(0, w - spacing);
}
function fit(ctx: Ctx, text: string, font: (s: number) => string, size: number, min: number, maxWidth: number, spacing = 0) {
  let s = size;
  for (; s > min; s--) {
    ctx.font = font(s);
    if (measureSpaced(ctx, text, spacing) <= maxWidth) break;
  }
  ctx.font = font(s);
  return s;
}
function diamond(ctx: Ctx, x: number, y: number, r: number, colour: string) {
  ctx.save();
  ctx.shadowColor = colour;
  ctx.shadowBlur = 10;
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
/** The site's clipped-corner portrait shape. */
function portraitPath(ctx: Ctx, x: number, y: number, s: number) {
  const c = s * 0.18;
  ctx.beginPath();
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + s, y);
  ctx.lineTo(x + s, y + s - c);
  ctx.lineTo(x + s - c, y + s);
  ctx.lineTo(x, y + s);
  ctx.lineTo(x, y + c);
  ctx.closePath();
}
function initials(name: string) {
  // Letters and digits only: "Warmaster (admin)" → "WA", not "W(".
  const parts = name.replace(/\(.*?\)/g, ' ').trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
}

/**
 * A portrait with a coloured frame and glow. `state`: 'won' = gold frame and crown, 'lost' =
 * desaturated and darkened, 'draw' = silver frame.
 */
function portrait(ctx: Ctx, imgs: Images, side: CardSide, x: number, y: number, s: number, gold: string, state: 'won' | 'lost' | 'draw' | 'none' = 'none') {
  const frame = state === 'won' ? gold : state === 'draw' ? SILVER : state === 'lost' ? '#555b61' : side.colour;
  ctx.save();
  ctx.shadowColor = state === 'lost' ? 'transparent' : hexA(frame.startsWith('#') ? frame : '#c9a24a', state === 'won' ? 0.85 : 0.5);
  ctx.shadowBlur = state === 'won' ? 26 : 14;
  ctx.fillStyle = '#16181b';
  portraitPath(ctx, x, y, s);
  ctx.fill();
  ctx.restore();

  ctx.save();
  portraitPath(ctx, x, y, s);
  ctx.clip();
  const img = side.avatar ? imgs.get(side.avatar) : null;
  if (state === 'lost') ctx.filter = 'grayscale(1) brightness(0.6)';
  if (!img && side.members && side.members.length >= 2) {
    side.members.slice(0, 2).forEach((m, i) => {
      ctx.save();
      ctx.beginPath();
      if (i === 0) {
        ctx.moveTo(x, y);
        ctx.lineTo(x + s, y);
        ctx.lineTo(x, y + s);
      } else {
        ctx.moveTo(x + s, y);
        ctx.lineTo(x + s, y + s);
        ctx.lineTo(x, y + s);
      }
      ctx.closePath();
      ctx.clip();
      const mi = m.avatar ? imgs.get(m.avatar) : null;
      if (mi) {
        const k = Math.max(s / (mi.naturalWidth || s), s / (mi.naturalHeight || s)) * 0.85;
        const w = (mi.naturalWidth || s) * k;
        const h = (mi.naturalHeight || s) * k;
        ctx.drawImage(mi, i === 0 ? x - w * 0.12 : x + s - w * 0.88, i === 0 ? y - h * 0.1 : y + s - h * 0.9, w, h);
      } else {
        ctx.fillStyle = mix(m.colour, '#000000', i === 0 ? 0.3 : 0.6);
        ctx.fillRect(x, y, s, s);
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.font = `900 ${Math.round(s * 0.26)}px ${HEAD}`;
        ctx.textAlign = 'center';
        ctx.fillText(m.name.trim()[0]?.toUpperCase() ?? '?', i === 0 ? x + s * 0.3 : x + s * 0.7, i === 0 ? y + s * 0.4 : y + s * 0.85);
        ctx.textAlign = 'left';
      }
      ctx.restore();
    });
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x + s, y);
    ctx.lineTo(x, y + s);
    ctx.stroke();
  } else if (img) {
    const iw = img.naturalWidth || s;
    const ih = img.naturalHeight || s;
    const k = Math.max(s / iw, s / ih);
    ctx.drawImage(img, x + (s - iw * k) / 2, y + (s - ih * k) / 2, iw * k, ih * k);
  } else {
    const g = ctx.createLinearGradient(x, y, x + s, y + s);
    g.addColorStop(0, mix(side.colour, '#000000', 0.25));
    g.addColorStop(1, mix(side.colour, '#000000', 0.7));
    ctx.fillStyle = g;
    ctx.fillRect(x, y, s, s);
    ctx.fillStyle = hexA('#ffffff', 0.92);
    ctx.font = `900 ${Math.round(s * 0.38)}px ${HEAD}`;
    ctx.textAlign = 'center';
    ctx.fillText(initials(side.name), x + s / 2, y + s * 0.63);
    ctx.textAlign = 'left';
  }
  ctx.filter = 'none';
  if (state === 'lost') {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(x, y, s, s);
  }
  // sheen
  const sh = ctx.createLinearGradient(x, y, x + s, y + s);
  sh.addColorStop(0, 'rgba(255,255,255,0.14)');
  sh.addColorStop(0.4, 'rgba(255,255,255,0)');
  sh.addColorStop(1, hexA(frame.startsWith('#') ? frame : '#c9a24a', 0.18));
  ctx.fillStyle = sh;
  ctx.fillRect(x, y, s, s);
  ctx.restore();

  ctx.save();
  ctx.lineWidth = state === 'won' ? 3.5 : 2.5;
  ctx.strokeStyle = frame;
  portraitPath(ctx, x, y, s);
  ctx.stroke();
  ctx.restore();

  // faction emblem badge in the bottom-left corner (skipped on small portraits)
  if (side.faction && s >= 50) {
    const r = Math.max(13, s * 0.21);
    const cx = x + r * 0.55;
    const cy = y + s - r * 0.55;
    ctx.save();
    ctx.fillStyle = '#0d0e10';
    ctx.strokeStyle = state === 'lost' ? '#555b61' : side.faction.colour;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    const em = side.faction.icon ? imgs.get(side.faction.icon) : null;
    if (em) {
      if (state === 'lost') ctx.filter = 'grayscale(1) brightness(0.7)';
      ctx.drawImage(em, cx - r * 0.85, cy - r * 0.85, r * 1.7, r * 1.7);
      ctx.filter = 'none';
    } else diamond(ctx, cx, cy, r * 0.45, side.faction.colour);
    ctx.restore();
  }
  if (state === 'won' && s >= 50) crown(ctx, x + s / 2, y - 4, s * 0.3, gold);
}

function crown(ctx: Ctx, cx: number, base: number, w: number, gold: string) {
  const h = w * 0.62;
  ctx.save();
  ctx.shadowColor = hexA(gold, 0.9);
  ctx.shadowBlur = 12;
  const g = ctx.createLinearGradient(0, base - h, 0, base);
  g.addColorStop(0, mix(gold, '#ffffff', 0.55));
  g.addColorStop(1, gold);
  ctx.fillStyle = g;
  ctx.strokeStyle = '#2a2010';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - w / 2, base);
  ctx.lineTo(cx - w / 2, base - h * 0.55);
  ctx.lineTo(cx - w / 4, base - h * 0.25);
  ctx.lineTo(cx, base - h);
  ctx.lineTo(cx + w / 4, base - h * 0.25);
  ctx.lineTo(cx + w / 2, base - h * 0.55);
  ctx.lineTo(cx + w / 2, base);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

export async function ensureCardFonts() {
  await Promise.all([`900 56px ${HEAD}`, `700 20px ${HEAD}`, `700 20px ${BODY}`, `600 20px ${BODY}`].map((f) => document.fonts.load(f).catch(() => null)));
}

const AV = 84; // tile portrait size
const HERO_H = 436;
const HERO_AV = 230;

function layout(spec: CardSpec) {
  const hasTimes = spec.groups.some((g) => g.tiles.some((t) => t.when || t.result?.note));
  const tileH = 166 + (hasTimes ? 18 : 0);
  let h = 44 + 130;
  if (spec.hero) h += 24 + HERO_H;
  if (spec.roster?.length) h += 22 + 76;
  h += 30;
  for (const g of spec.groups) h += Math.ceil(g.tiles.length / 3) * (tileH + 14) + (g.big || g.caption ? 0 : 0);
  if (spec.standings?.rows.length) h += (spec.groups.length ? 18 : 0) + 44 + spec.standings.rows.length * 50 + 12;
  h += 20 + 18 + 24 + 36;
  return { h, tileH };
}

export async function drawCard(canvas: HTMLCanvasElement, spec: CardSpec, scale = 1.5) {
  await ensureCardFonts();
  const sides = [...spec.groups.flatMap((g) => g.tiles.flatMap((t) => [t.a, t.b])), ...(spec.hero ? [spec.hero.a, spec.hero.b] : [])];
  const memberIcons = sides.flatMap((s) => (s.members ?? []).map((m) => m.faction?.icon));
  const imgs = await loadAll([
    spec.heroArt,
    spec.logo,
    ...sides.flatMap((s) => [s.avatar, s.faction?.icon, ...(s.members ?? []).map((m) => m.avatar)]),
    ...memberIcons,
    ...(spec.roster ?? []).flatMap((r) => [r.avatar, r.faction?.icon, ...(r.members ?? []).map((m) => m.avatar)]),
    ...(spec.standings?.rows ?? []).flatMap((r) => [r.avatar, r.faction?.icon, ...(r.members ?? []).map((m) => m.avatar)]),
  ]);
  const { h: H, tileH } = layout(spec);
  const C = spec.colours;
  const gold = C.primary;
  const goldLight = mix(C.primary, '#ffffff', 0.45);
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.textBaseline = 'alphabetic';

  // Background
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);
  const rg = ctx.createRadialGradient(W / 2, 0, 0, W / 2, 0, W * 0.75);
  rg.addColorStop(0, mix(C.accent, C.bg, 0.65));
  rg.addColorStop(1, hexA(C.bg, 0));
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, H);
  const hero = spec.heroArt ? imgs.get(spec.heroArt) : null;
  if (hero) {
    ctx.save();
    ctx.globalAlpha = 0.22;
    ctx.globalCompositeOperation = 'screen';
    const iw = hero.naturalWidth || 1600;
    const ih = hero.naturalHeight || 900;
    const s = Math.max(W / iw, H / ih);
    ctx.drawImage(hero, (W - iw * s) / 2, (H - ih * s) / 2, iw * s, ih * s);
    ctx.restore();
  }

  // Header
  let y = 44;
  let tx = PAD;
  const logo = spec.logo ? imgs.get(spec.logo) : null;
  if (logo) {
    ctx.drawImage(logo, PAD, y, 84, 84);
    tx = PAD + 84 + 22;
  }
  const stampW = spec.stamp ? 230 : 0;
  ctx.fillStyle = gold;
  ctx.font = `700 17px ${BODY}`;
  spaced(ctx, spec.kicker.toUpperCase(), tx, y + 18, 6);
  const titleMax = W - PAD - tx - stampW - 10;
  fit(ctx, spec.title.toUpperCase(), (s) => `900 ${s}px ${HEAD}`, 56, 30, titleMax, 2);
  const tg = ctx.createLinearGradient(0, y + 30, 0, y + 80);
  tg.addColorStop(0, goldLight);
  tg.addColorStop(0.55, gold);
  tg.addColorStop(1, mix(C.primary, '#000000', 0.3));
  ctx.fillStyle = tg;
  spaced(ctx, spec.title.toUpperCase(), tx, y + 78, 2);
  ctx.fillStyle = C.muted;
  fit(ctx, spec.subtitle.toUpperCase(), (s) => `600 ${s}px ${BODY}`, 19, 13, titleMax, 2.3);
  spaced(ctx, spec.subtitle.toUpperCase(), tx, y + 112, 2.3);
  if (spec.stamp) drawStamp(ctx, spec.stamp, W - PAD - stampW / 2 + 8, y + 58, stampW, C);
  y += 130;
  ctx.fillStyle = hexA(gold, 0.33);
  ctx.fillRect(PAD, y, W - PAD * 2, 1);

  if (spec.hero) {
    y += 24;
    drawHero(ctx, imgs, spec.hero, y, C, gold);
    y += HERO_H;
  }

  // Roster with portraits
  if (spec.roster?.length) {
    y += 22;
    const n = spec.roster.length;
    const gap = 10;
    const cw = (W - PAD * 2 - gap * (n - 1)) / n;
    spec.roster.forEach((p, i) => {
      const x = PAD + i * (cw + gap);
      ctx.fillStyle = hexA(C.surface, 0.85);
      ctx.fillRect(x, y, cw, 76);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, 75);
      ctx.fillStyle = p.colour;
      ctx.fillRect(x, y, cw, 3);
      portrait(ctx, imgs, p, x + 10, y + 12, 54, gold);
      const tx2 = x + 76;
      ctx.fillStyle = gold;
      ctx.font = `900 13px ${HEAD}`;
      ctx.fillText(`#${p.seed}`, tx2, y + 27);
      ctx.fillStyle = C.text;
      fit(ctx, p.name.toUpperCase(), (s) => `700 ${s}px ${BODY}`, 21, 12, cw - 86, 0.6);
      spaced(ctx, p.name.toUpperCase(), tx2, y + 49, 0.6);
      ctx.fillStyle = p.faction ? mix(p.faction.colour, '#ffffff', 0.25) : C.muted;
      fit(ctx, (p.faction?.name ?? 'Faction TBC').toUpperCase(), (s) => `600 ${s}px ${BODY}`, 13, 9, cw - 86, 1.2);
      spaced(ctx, (p.faction?.name ?? 'Faction TBC').toUpperCase(), tx2, y + 66, 1.2);
    });
    y += 76;
  }
  y += 30;

  // Match groups
  for (const g of spec.groups) {
    const rows = Math.ceil(g.tiles.length / 3);
    const gh = rows * (tileH + 14) - 14;
    const box = !!(g.big || g.caption);
    if (box) {
      const lg = ctx.createLinearGradient(0, y, 0, y + gh);
      lg.addColorStop(0, hexA(gold, 0.13));
      lg.addColorStop(1, hexA(gold, 0.03));
      ctx.fillStyle = lg;
      ctx.fillRect(PAD, y, 92, gh);
      ctx.strokeStyle = hexA(gold, 0.27);
      ctx.strokeRect(PAD + 0.5, y + 0.5, 91, gh - 1);
      ctx.fillStyle = C.muted;
      fit(ctx, g.caption.toUpperCase(), (s) => `700 ${s}px ${BODY}`, 12, 8, 84, 3);
      spaced(ctx, g.caption.toUpperCase(), PAD + 46, y + gh / 2 - 14, 3, 'center');
      ctx.fillStyle = goldLight;
      fit(ctx, g.big, (s) => `900 ${s}px ${HEAD}`, 32, 14, 80);
      ctx.textAlign = 'center';
      ctx.fillText(g.big, PAD + 46, y + gh / 2 + 20);
      ctx.textAlign = 'left';
    }
    const gx = box ? PAD + 92 + 14 : PAD;
    const tw = (W - PAD - gx - 28) / 3;
    g.tiles.forEach((t, i) => {
      const x = gx + (i % 3) * (tw + 14);
      const ty = y + Math.floor(i / 3) * (tileH + 14);
      drawTile(ctx, imgs, t, x, ty, tw, tileH, C, gold);
    });
    y += gh + 14;
  }

  // Standings
  if (spec.standings?.rows.length) {
    if (spec.groups.length) y += 18;
    ctx.fillStyle = gold;
    ctx.font = `700 15px ${BODY}`;
    spaced(ctx, (spec.standings.title ?? 'Standings').toUpperCase(), PAD, y + 20, 5);
    const cols = [
      { k: 'P', x: 700 },
      { k: 'W', x: 760 },
      { k: 'D', x: 820 },
      { k: 'L', x: 880 },
      { k: '+/−', x: 950 },
      { k: 'PTS', x: 1030 },
    ];
    ctx.fillStyle = C.muted;
    ctx.font = `700 13px ${BODY}`;
    for (const c of cols) spaced(ctx, c.k, c.x, y + 20, 2.5, 'center');
    spaced(ctx, 'FORM', 1112, y + 20, 2.5, 'center');
    y += 32;
    const q = spec.standings.qualifyCount ?? 0;
    spec.standings.rows.forEach((r, i) => {
      const ry = y + i * 50;
      const rh = 46;
      const lead = i === 0 && r.played > 0;
      ctx.fillStyle = i % 2 ? hexA(C.surface, 0.55) : hexA(C.surface, 0.85);
      ctx.fillRect(PAD, ry, W - PAD * 2, rh);
      if (lead) {
        const lg = ctx.createLinearGradient(PAD, 0, W - PAD, 0);
        lg.addColorStop(0, hexA(gold, 0.22));
        lg.addColorStop(1, hexA(gold, 0.02));
        ctx.fillStyle = lg;
        ctx.fillRect(PAD, ry, W - PAD * 2, rh);
      }
      ctx.fillStyle = r.colour;
      ctx.fillRect(PAD, ry, 4, rh);
      ctx.fillStyle = lead ? goldLight : C.text;
      ctx.font = `900 20px ${HEAD}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(r.pos), PAD + 32, ry + 30);
      ctx.textAlign = 'left';
      portrait(ctx, imgs, r, PAD + 58, ry + 5, 36, gold, lead ? 'won' : 'none');
      ctx.fillStyle = C.text;
      fit(ctx, r.name.toUpperCase(), (s) => `700 ${s}px ${BODY}`, 23, 13, 300, 0.8);
      const nw = spaced(ctx, r.name.toUpperCase(), PAD + 110, ry + 31, 0.8);
      let fx = PAD + 122 + nw;
      if (r.faction) {
        ctx.fillStyle = mix(r.faction.colour, '#ffffff', 0.2);
        fit(ctx, r.faction.name.toUpperCase(), (s) => `600 ${s}px ${BODY}`, 14, 9, 560 - (fx - PAD), 1.5);
        fx += spaced(ctx, r.faction.name.toUpperCase(), fx, ry + 30, 1.5) + 10;
      }
      if (r.tied) {
        ctx.fillStyle = C.muted;
        ctx.font = `600 13px ${BODY}`;
        spaced(ctx, 'TIED', fx, ry + 30, 2);
      }
      const vals = [r.played, r.won, r.drawn, r.lost, r.diff === undefined ? '' : r.diff > 0 ? `+${r.diff}` : String(r.diff), r.points];
      vals.forEach((v, j) => {
        ctx.fillStyle = j === 5 ? goldLight : C.text;
        ctx.font = j === 5 ? `900 21px ${HEAD}` : `600 21px ${BODY}`;
        ctx.textAlign = 'center';
        ctx.fillText(String(v), cols[j].x, ry + 31);
        ctx.textAlign = 'left';
      });
      const form = r.form.slice(-5);
      form.forEach((f, j) => {
        const fxx = 1112 - (form.length * 19) / 2 + j * 19;
        ctx.fillStyle = f === 'W' ? '#3fbf8f' : f === 'L' ? C.accent : '#8a8f96';
        ctx.fillRect(fxx, ry + 15, 15, 15);
        ctx.fillStyle = '#0b0c0e';
        ctx.font = `700 11px ${BODY}`;
        ctx.textAlign = 'center';
        ctx.fillText(f, fxx + 7.5, ry + 27);
        ctx.textAlign = 'left';
      });
      if (q && i === q - 1 && i < spec.standings!.rows.length - 1) {
        ctx.fillStyle = hexA(gold, 0.7);
        ctx.fillRect(PAD, ry + rh + 1.5, W - PAD * 2, 1.5);
      }
    });
    y += spec.standings.rows.length * 50 + 12;
  }

  // Footer
  y += 20;
  ctx.fillStyle = hexA(gold, 0.33);
  ctx.fillRect(PAD, y, W - PAD * 2, 1);
  y += 18 + 24;
  ctx.font = `600 18px ${BODY}`;
  if (spec.footerLeft) richLine(ctx, spec.footerLeft.toUpperCase(), PAD, y, 'left', C.muted, goldLight);
  if (spec.footerRight) richLine(ctx, spec.footerRight.toUpperCase(), W - PAD, y, 'right', C.muted, goldLight);
}

function drawHero(ctx: Ctx, imgs: Images, h: NonNullable<CardSpec['hero']>, y: number, C: CardSpec['colours'], gold: string) {
  const x = PAD;
  const w = W - PAD * 2;
  const r = h.result;
  const isDraw = r.winner === 'draw';
  const stateOf = (side: 'a' | 'b'): 'won' | 'lost' | 'draw' | 'none' => (r.winner === null ? 'none' : isDraw ? 'draw' : r.winner === side ? 'won' : 'lost');
  const accent = isDraw ? SILVER : gold;

  // panel
  ctx.save();
  ctx.shadowColor = hexA(accent.startsWith('#') ? accent : '#c9a24a', 0.35);
  ctx.shadowBlur = 40;
  const pg = ctx.createLinearGradient(0, y, 0, y + HERO_H);
  pg.addColorStop(0, mix(C.surface, '#000000', 0.1));
  pg.addColorStop(1, mix(C.surface, '#000000', 0.45));
  ctx.fillStyle = pg;
  ctx.fillRect(x, y, w, HERO_H);
  ctx.restore();

  const ay = y + 70;
  const axL = x + 70;
  const axR = x + w - 70 - HERO_AV;
  const TEAM_AV = 172;
  const TEAM_W = TEAM_AV * 2 + 14;
  const team = (sd: CardSide) => (sd.members?.length ?? 0) >= 2;
  const centreOf = (side: 'a' | 'b') => {
    const t = team(side === 'a' ? h.a : h.b);
    if (side === 'a') return t ? x + 36 + TEAM_W / 2 : axL + HERO_AV / 2;
    return t ? x + w - 36 - TEAM_W / 2 : axR + HERO_AV / 2;
  };
  // Free space between the two sides, for the headline and score.
  const innerW = centreOf('b') - centreOf('a') - (team(h.a) ? TEAM_W / 2 : HERO_AV / 2) - (team(h.b) ? TEAM_W / 2 : HERO_AV / 2);

  // god-rays behind the winner (or both for a draw)
  const rays = (cx: number, cy: number, col: string) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, HERO_H);
    ctx.clip();
    const rg = ctx.createRadialGradient(cx, cy, 10, cx, cy, 330);
    rg.addColorStop(0, hexA(col, 0.45));
    rg.addColorStop(1, hexA(col, 0));
    ctx.fillStyle = rg;
    for (let i = 0; i < 18; i++) {
      const a0 = (i / 18) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 340, a0, a0 + Math.PI / 36);
      ctx.closePath();
      ctx.fill();
    }
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 260);
    glow.addColorStop(0, hexA(col, 0.28));
    glow.addColorStop(1, hexA(col, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(x, y, w, HERO_H);
    ctx.restore();
  };
  if (r.winner === 'a' || r.winner === 'b') rays(centreOf(r.winner), ay + HERO_AV / 2, gold);
  if (isDraw) {
    rays(centreOf('a'), ay + HERO_AV / 2, SILVER);
    rays(centreOf('b'), ay + HERO_AV / 2, SILVER);
  }
  ctx.strokeStyle = hexA(accent.startsWith('#') ? accent : '#c9a24a', 0.8);
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 1, y + 1, w - 2, HERO_H - 2);

  // Teams: each partner gets their own portrait and faction badge, side by side.
  const drawSide = (sd: CardSide, side: 'a' | 'b') => {
    if (!team(sd)) return portrait(ctx, imgs, sd, side === 'a' ? axL : axR, ay, HERO_AV, gold, stateOf(side));
    const cx = centreOf(side);
    const gap = 14;
    const left = cx - TEAM_AV - gap / 2;
    sd.members!.slice(0, 2).forEach((m, i) => {
      const px = left + i * (TEAM_AV + gap);
      portrait(ctx, imgs, { name: m.name, colour: m.colour, avatar: m.avatar, faction: m.faction ?? null }, px, ay + 18, TEAM_AV, gold, stateOf(side));
      const st = stateOf(side);
      ctx.fillStyle = st === 'lost' ? '#7d828a' : C.text;
      fit(ctx, m.name.toUpperCase(), (z) => `700 ${z}px ${BODY}`, 18, 11, TEAM_AV, 1);
      spaced(ctx, m.name.toUpperCase(), px + TEAM_AV / 2, ay + 18 + TEAM_AV + 28, 1, 'center');
      if (m.faction?.name) {
        ctx.fillStyle = st === 'lost' ? '#6f747a' : m.faction.colour;
        ctx.font = `700 12px ${BODY}`;
        spaced(ctx, m.faction.name.toUpperCase(), px + TEAM_AV / 2, ay + 18 + TEAM_AV + 46, 2, 'center');
      }
    });
  };
  drawSide(h.a, 'a');
  drawSide(h.b, 'b');

  // names, result words and factions
  const nameBlock = (sd: CardSide, side: 'a' | 'b') => {
    const st = stateOf(side);
    const cx = centreOf(side);
    const isTeam = team(sd);
    const ny = ay + HERO_AV + (isTeam ? 86 : 60);
    ctx.fillStyle = st === 'won' ? mix(gold, '#ffffff', 0.4) : st === 'lost' ? '#8a8f96' : st === 'draw' ? SILVER : C.text;
    fit(ctx, sd.name.toUpperCase(), (z) => `900 ${z}px ${HEAD}`, isTeam ? 30 : 34, 14, isTeam ? TEAM_AV * 2 + 20 : HERO_AV + 90, 1.5);
    spaced(ctx, sd.name.toUpperCase(), cx, ny, 1.5, 'center');
    const word = st === 'won' ? 'VICTORY' : st === 'lost' ? 'DEFEATED' : st === 'draw' ? 'DRAW' : '';
    const fac = isTeam ? '' : sd.faction?.name?.toUpperCase();
    ctx.font = `700 16px ${BODY}`;
    const line = [word, fac].filter(Boolean).join('  ·  ');
    if (line) {
      ctx.fillStyle = st === 'won' ? gold : st === 'lost' ? '#6f747a' : st === 'draw' ? SILVER : C.muted;
      spaced(ctx, line, cx, ny + 26, 3, 'center');
    }
  };
  nameBlock(h.a, 'a');
  nameBlock(h.b, 'b');

  // centre: headline, score, details
  const cx = x + w / 2;
  ctx.fillStyle = accent === gold ? goldText(gold) : SILVER;
  fit(ctx, h.headline.toUpperCase(), (z) => `900 ${z}px ${HEAD}`, 26, 14, innerW - 30, 2);
  spaced(ctx, h.headline.toUpperCase(), cx, ay + 40, 2, 'center');
  const centre = r.centre;
  fit(ctx, centre, (z) => `900 ${z}px ${HEAD}`, 72, 30, innerW - 50);
  const bw = Math.max(170, ctx.measureText(centre).width + 50);
  ctx.save();
  ctx.shadowColor = hexA(isDraw ? SILVER : gold, 0.6);
  ctx.shadowBlur = 24;
  ctx.fillStyle = isDraw ? hexA(SILVER, 0.1) : hexA(gold, 0.14);
  ctx.fillRect(cx - bw / 2, ay + 70, bw, 100);
  ctx.restore();
  ctx.strokeStyle = isDraw ? hexA(SILVER, 0.8) : hexA(gold, 0.9);
  ctx.lineWidth = 2;
  ctx.strokeRect(cx - bw / 2, ay + 70, bw, 100);
  ctx.fillStyle = isDraw ? SILVER : goldText(gold);
  ctx.textAlign = 'center';
  ctx.fillText(centre, cx, ay + 145);
  ctx.textAlign = 'left';
  ctx.fillStyle = C.muted;
  ctx.font = `600 17px ${BODY}`;
  h.lines.forEach((l, i) => spaced(ctx, l.toUpperCase(), cx, ay + 212 + i * 24, 2.5, 'center'));
}
const goldText = (gold: string) => mix(gold, '#ffffff', 0.35);

function drawStamp(ctx: Ctx, stamp: NonNullable<CardSpec['stamp']>, cx: number, cy: number, stampW: number, C: CardSpec['colours']) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((-4 * Math.PI) / 180);
  const bw = stampW - 20;
  const bh = stamp.small ? 104 : 80;
  ctx.fillStyle = hexA(C.accent, 0.12);
  ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
  ctx.strokeStyle = C.accent;
  ctx.lineWidth = 2;
  ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
  ctx.fillStyle = mix(C.accent, '#ffffff', 0.25);
  const words = stamp.big.toUpperCase().split(/\s+/);
  const lines = words.length > 1 && words.join(' ').length > 9 ? [words.slice(0, Math.ceil(words.length / 2)).join(' '), words.slice(Math.ceil(words.length / 2)).join(' ')] : [words.join(' ')];
  const top = stamp.small ? -bh / 2 + 34 : -bh / 2 + (lines.length > 1 ? 32 : 50);
  lines.forEach((l, i) => {
    fit(ctx, l, (s) => `900 ${s}px ${HEAD}`, 26, 14, bw - 24, 2);
    spaced(ctx, l, 0, top + i * 30, 2, 'center');
  });
  if (stamp.small) {
    ctx.fillStyle = C.text;
    ctx.font = `700 13px ${BODY}`;
    spaced(ctx, stamp.small.toUpperCase(), 0, top + lines.length * 30 + 4, 4, 'center');
  }
  ctx.restore();
}

/** Text where *stars* mark highlighted runs. */
function richLine(ctx: Ctx, text: string, x: number, y: number, align: 'left' | 'right', base: string, hi: string) {
  const parts = text.split('*');
  const sp = 1.8;
  const total = parts.reduce((w, p) => w + measureSpaced(ctx, p, sp) + (p ? sp : 0), 0);
  let cx = align === 'left' ? x : x - total;
  parts.forEach((p, i) => {
    if (!p) return;
    ctx.fillStyle = i % 2 ? hi : base;
    cx += spaced(ctx, p, cx, y, sp) + sp;
  });
}

function drawTile(ctx: Ctx, imgs: Images, t: CardTile, x: number, y: number, w: number, h: number, C: CardSpec['colours'], gold: string) {
  const r = t.result;
  const played = !!r;
  const isDraw = r?.winner === 'draw';
  const edge = !played ? 'rgba(255,255,255,0.08)' : isDraw ? hexA(SILVER, 0.75) : r?.winner ? hexA(gold, 0.85) : 'rgba(255,255,255,0.2)';

  ctx.save();
  if (played && r?.winner) {
    ctx.shadowColor = isDraw ? hexA(SILVER, 0.35) : hexA(gold, 0.45);
    ctx.shadowBlur = 22;
  }
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, mix(C.surface, '#ffffff', 0.04));
  g.addColorStop(1, mix(C.surface, '#000000', 0.18));
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();

  // the winner's half glows
  if (played && r?.winner && !isDraw) {
    const wx = r.winner === 'a' ? x : x + w / 2;
    const hg = ctx.createLinearGradient(r.winner === 'a' ? x : x + w, 0, x + w / 2, 0);
    hg.addColorStop(0, hexA(gold, 0.22));
    hg.addColorStop(1, hexA(gold, 0));
    ctx.fillStyle = hg;
    ctx.fillRect(wx, y, w / 2, h);
  } else if (isDraw) {
    ctx.fillStyle = hexA(SILVER, 0.06);
    ctx.fillRect(x, y, w, h);
  }
  ctx.strokeStyle = edge;
  ctx.lineWidth = played ? 2 : 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

  // top: ribbon for fought battles, else room label
  if (played) {
    const txt = isDraw ? 'HONOURS EVEN' : r?.winner ? 'BATTLE FOUGHT' : 'ABANDONED';
    const col = isDraw ? SILVER : r?.winner ? gold : '#8a8f96';
    ctx.font = `700 11px ${BODY}`;
    const tw2 = measureSpaced(ctx, txt, 3) + 28;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x + w / 2 - tw2 / 2 - 8, y);
    ctx.lineTo(x + w / 2 + tw2 / 2 + 8, y);
    ctx.lineTo(x + w / 2 + tw2 / 2, y + 18);
    ctx.lineTo(x + w / 2 - tw2 / 2, y + 18);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#121212';
    spaced(ctx, txt, x + w / 2, y + 13, 3, 'center');
  } else {
    const tg = ctx.createLinearGradient(x, 0, x + w, 0);
    tg.addColorStop(0, hexA(gold, 0));
    tg.addColorStop(0.5, hexA(gold, 0.55));
    tg.addColorStop(1, hexA(gold, 0));
    ctx.fillStyle = tg;
    ctx.fillRect(x, y, w, 2);
    if (t.label) {
      ctx.fillStyle = mix(C.muted, C.bg, 0.3);
      ctx.font = `700 11px ${BODY}`;
      spaced(ctx, t.label.toUpperCase(), x + w / 2, y + 15, 3.3, 'center');
    }
  }

  // portraits
  const top = y + 30;
  const stateOf = (side: 'a' | 'b'): 'won' | 'lost' | 'draw' | 'none' => (!r || r.winner === null ? 'none' : r.winner === 'draw' ? 'draw' : r.winner === side ? 'won' : 'lost');
  const ax = x + 16;
  const bx = x + w - 16 - AV;
  portrait(ctx, imgs, t.a, ax, top, AV, gold, stateOf('a'));
  portrait(ctx, imgs, t.b, bx, top, AV, gold, stateOf('b'));

  // centre
  const midY = top + AV / 2;
  const cx = x + w / 2;
  const centre = r ? r.centre : 'VS';
  if (!played) {
    ctx.fillStyle = C.accent;
    ctx.font = `900 24px ${HEAD}`;
    ctx.textAlign = 'center';
    ctx.save();
    ctx.shadowColor = hexA(C.accent, 0.8);
    ctx.shadowBlur = 14;
    ctx.fillText('VS', cx, midY + 9);
    ctx.restore();
    ctx.textAlign = 'left';
  } else {
    const col = isDraw ? SILVER : r?.winner ? mix(gold, '#ffffff', 0.35) : '#8a8f96';
    fit(ctx, centre, (s) => `900 ${s}px ${HEAD}`, 22, 12, w - AV * 2 - 50);
    const cw = Math.max(56, ctx.measureText(centre).width + 20);
    ctx.fillStyle = isDraw ? hexA(SILVER, 0.12) : hexA(gold, 0.16);
    ctx.fillRect(cx - cw / 2, midY - 18, cw, 34);
    ctx.strokeStyle = isDraw ? hexA(SILVER, 0.7) : hexA(gold, 0.75);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cx - cw / 2, midY - 18, cw, 34);
    ctx.fillStyle = col;
    ctx.textAlign = 'center';
    ctx.fillText(centre, cx, midY + 7);
    ctx.textAlign = 'left';
  }

  // names and factions under the portraits
  const nameY = top + AV + 22;
  const maxW = w / 2 - 22;
  const drawName = (s: CardSide, side: 'a' | 'b') => {
    const st = stateOf(side);
    const ax2 = side === 'a' ? x + 12 : x + w - 12;
    const align = side === 'a' ? 'left' : 'right';
    const name = s.name.toUpperCase();
    fit(ctx, name, (z) => `700 ${z}px ${BODY}`, 22, 10, maxW, 0.6);
    ctx.fillStyle = st === 'won' ? mix(gold, '#ffffff', 0.35) : st === 'lost' ? '#7d8288' : st === 'draw' ? SILVER : C.text;
    spaced(ctx, name, ax2, nameY, 0.6, align);
    const sub = st === 'won' ? 'VICTORY' : st === 'lost' ? 'DEFEATED' : st === 'draw' ? 'DRAW' : (s.faction?.name ?? '').toUpperCase();
    if (sub) {
      ctx.fillStyle = st === 'won' ? gold : st === 'lost' ? '#6a6f75' : st === 'draw' ? SILVER : s.faction ? mix(s.faction.colour, '#ffffff', 0.25) : C.muted;
      fit(ctx, sub, (z) => `700 ${z}px ${BODY}`, 13, 9, maxW, 2);
      spaced(ctx, sub, ax2, nameY + 17, 2, align);
    }
  };
  drawName(t.a, 'a');
  drawName(t.b, 'b');

  const foot = r?.note ?? t.when;
  if (foot) {
    ctx.fillStyle = C.muted;
    ctx.font = `600 13px ${BODY}`;
    spaced(ctx, foot.toUpperCase(), cx, y + h - 9, 1.6, 'center');
  }
}

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the image'))), 'image/png'));
}

/** Turns an inline <svg> element (e.g. a rendered Sigil) into a data: URL usable on a canvas. */
export function svgToDataUrl(svg: SVGElement): string {
  const clone = svg.cloneNode(true) as SVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', '96');
  clone.setAttribute('height', '96');
  clone.removeAttribute('style');
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
}
