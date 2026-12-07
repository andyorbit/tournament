/**
 * Draws shareable "picture cards" (fixtures, results, standings, playoffs) on a canvas in the
 * browser, using the site's own fonts, colours and art. The PNG is then posted to Discord by the
 * Worker. Pure drawing: no network access except loading same-origin art.
 */

export interface CardSide {
  name: string;
  colour: string;
}

export interface CardTile {
  label?: string; // e.g. "ROOM 1"
  a: CardSide;
  b: CardSide;
  /** 'a' | 'b' winner, 'draw', or null when not played. */
  result?: { winner: 'a' | 'b' | 'draw' | null; centre: string; note?: string } | null;
  when?: string | null;
}

export interface CardGroup {
  caption: string; // e.g. "ROUND"
  big: string; // e.g. "III" or "QF"
  tiles: CardTile[];
}

export interface CardStandingRow {
  pos: number;
  name: string;
  colour: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  points: number;
  diff?: number;
  form: ('W' | 'D' | 'L')[];
  qualifies?: boolean;
  tied?: boolean;
}

export interface CardSpec {
  kicker: string;
  title: string;
  subtitle: string;
  stamp?: { big: string; small?: string } | null;
  roster?: { seed: number; name: string; colour: string }[] | null;
  groups: CardGroup[];
  standings?: { rows: CardStandingRow[]; qualifyCount?: number; title?: string } | null;
  footerLeft?: string;
  footerRight?: string;
  colours: { primary: string; accent: string; bg: string; surface: string; text: string; muted: string };
  heroArt?: string | null; // URL
  logo?: string | null; // URL
}

export const PLAYER_PALETTE = ['#3b6db3', '#c9a24a', '#b3412e', '#3fbf8f', '#9b59d0', '#d07a2f', '#4fb3c9', '#c94f8a', '#8fb33f', '#7a7ad0'];

const W = 1200;
const PAD = 48;
const HEAD = 'Cinzel';
const BODY = "'Barlow Condensed'";

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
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
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}

/** Text with letter spacing (works in every browser, unlike ctx.letterSpacing). */
function spaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, spacing: number, align: 'left' | 'center' | 'right' = 'left') {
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
function measureSpaced(ctx: CanvasRenderingContext2D, text: string, spacing: number) {
  let w = 0;
  for (const ch of text) w += ctx.measureText(ch).width + spacing;
  return Math.max(0, w - spacing);
}
/** Largest font size (down to min) at which text fits maxWidth. */
function fit(ctx: CanvasRenderingContext2D, text: string, font: (s: number) => string, size: number, min: number, maxWidth: number, spacing = 0) {
  let s = size;
  for (; s > min; s--) {
    ctx.font = font(s);
    if (measureSpaced(ctx, text, spacing) <= maxWidth) break;
  }
  ctx.font = font(s);
  return s;
}
function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string) {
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

export async function ensureCardFonts() {
  await Promise.all(
    [`900 56px ${HEAD}`, `700 20px ${HEAD}`, `700 20px ${BODY}`, `600 20px ${BODY}`].map((f) => document.fonts.load(f).catch(() => null)),
  );
}

function layout(spec: CardSpec) {
  const hasTimes = spec.groups.some((g) => g.tiles.some((t) => t.when || t.result?.note));
  const tileH = hasTimes ? 86 : 68;
  let h = 44 + 130; // header + rule
  if (spec.roster?.length) h += 22 + 46;
  h += 26;
  for (const g of spec.groups) h += Math.ceil(g.tiles.length / 3) * (tileH + 12);
  if (spec.standings?.rows.length) h += (spec.groups.length ? 18 : 0) + 44 + spec.standings.rows.length * 40 + 12;
  h += 20 + 18 + 24 + 36; // footer
  return { h, tileH };
}

export async function drawCard(canvas: HTMLCanvasElement, spec: CardSpec, scale = 1.5) {
  await ensureCardFonts();
  const [hero, logo] = await Promise.all([spec.heroArt ? loadImage(spec.heroArt) : null, spec.logo ? loadImage(spec.logo) : null]);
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
  if (spec.stamp) {
    ctx.save();
    ctx.translate(W - PAD - stampW / 2 + 8, y + 58);
    ctx.rotate((-4 * Math.PI) / 180);
    const bw = stampW - 20;
    const bh = spec.stamp.small ? 104 : 80;
    ctx.fillStyle = hexA(C.accent, 0.12);
    ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
    ctx.strokeStyle = C.accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
    ctx.fillStyle = mix(C.accent, '#ffffff', 0.25);
    const words = spec.stamp.big.toUpperCase().split(/\s+/);
    const lines = words.length > 1 && words.join(' ').length > 9 ? [words.slice(0, Math.ceil(words.length / 2)).join(' '), words.slice(Math.ceil(words.length / 2)).join(' ')] : [words.join(' ')];
    const top = spec.stamp.small ? -bh / 2 + 34 : -bh / 2 + (lines.length > 1 ? 32 : 50);
    lines.forEach((l, i) => {
      fit(ctx, l, (s) => `900 ${s}px ${HEAD}`, 26, 14, bw - 24, 2);
      spaced(ctx, l, 0, top + i * 30, 2, 'center');
    });
    if (spec.stamp.small) {
      ctx.fillStyle = C.text;
      ctx.font = `700 13px ${BODY}`;
      spaced(ctx, spec.stamp.small.toUpperCase(), 0, top + lines.length * 30 + 4, 4, 'center');
    }
    ctx.restore();
  }
  y += 130;
  ctx.fillStyle = hexA(gold, 0.33);
  ctx.fillRect(PAD, y, W - PAD * 2, 1);

  // Roster
  if (spec.roster?.length) {
    y += 22;
    const n = spec.roster.length;
    const gap = 10;
    const cw = (W - PAD * 2 - gap * (n - 1)) / n;
    spec.roster.forEach((p, i) => {
      const x = PAD + i * (cw + gap);
      ctx.fillStyle = hexA(C.surface, 0.85);
      ctx.fillRect(x, y, cw, 46);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, 45);
      ctx.fillStyle = p.colour;
      ctx.fillRect(x, y, 4, 46);
      ctx.strokeStyle = hexA(gold, 0.55);
      ctx.strokeRect(x + 16.5, y + 10.5, 26, 26);
      ctx.fillStyle = gold;
      ctx.font = `900 15px ${HEAD}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(p.seed), x + 29.5, y + 29);
      ctx.textAlign = 'left';
      ctx.fillStyle = C.text;
      fit(ctx, p.name.toUpperCase(), (s) => `700 ${s}px ${BODY}`, 21, 12, cw - 64, 0.8);
      spaced(ctx, p.name.toUpperCase(), x + 54, y + 30, 0.8);
    });
    y += 46;
  }
  y += 26;

  // Match groups
  for (const g of spec.groups) {
    const rows = Math.ceil(g.tiles.length / 3);
    const gh = rows * (tileH + 12) - 12;
    const lg = ctx.createLinearGradient(0, y, 0, y + gh);
    lg.addColorStop(0, hexA(gold, 0.13));
    lg.addColorStop(1, hexA(gold, 0.03));
    ctx.fillStyle = lg;
    ctx.fillRect(PAD, y, 92, gh);
    ctx.strokeStyle = hexA(gold, 0.27);
    ctx.strokeRect(PAD + 0.5, y + 0.5, 91, gh - 1);
    ctx.fillStyle = C.muted;
    ctx.font = `700 12px ${BODY}`;
    spaced(ctx, g.caption.toUpperCase(), PAD + 46, y + gh / 2 - 12, 3.6, 'center');
    ctx.fillStyle = goldLight;
    fit(ctx, g.big, (s) => `900 ${s}px ${HEAD}`, 30, 14, 80);
    ctx.textAlign = 'center';
    ctx.fillText(g.big, PAD + 46, y + gh / 2 + 20);
    ctx.textAlign = 'left';

    const gx = PAD + 92 + 14;
    const tw = (W - PAD - gx - 24) / 3;
    g.tiles.forEach((t, i) => {
      const x = gx + (i % 3) * (tw + 12);
      const ty = y + Math.floor(i / 3) * (tileH + 12);
      drawTile(ctx, t, x, ty, tw, tileH, C, gold);
    });
    y += gh + 12;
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
      const ry = y + i * 40;
      ctx.fillStyle = i % 2 ? hexA(C.surface, 0.55) : hexA(C.surface, 0.85);
      ctx.fillRect(PAD, ry, W - PAD * 2, 36);
      if (i === 0 && r.played > 0) {
        ctx.fillStyle = hexA(gold, 0.12);
        ctx.fillRect(PAD, ry, W - PAD * 2, 36);
      }
      ctx.fillStyle = r.colour;
      ctx.fillRect(PAD, ry, 4, 36);
      ctx.fillStyle = i === 0 && r.played > 0 ? goldLight : C.text;
      ctx.font = `900 18px ${HEAD}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(r.pos), PAD + 34, ry + 25);
      ctx.textAlign = 'left';
      diamond(ctx, PAD + 66, ry + 18, 6, r.colour);
      ctx.fillStyle = C.text;
      fit(ctx, r.name.toUpperCase(), (s) => `700 ${s}px ${BODY}`, 22, 13, 520, 0.8);
      const nw = spaced(ctx, r.name.toUpperCase(), PAD + 84, ry + 26, 0.8);
      if (r.tied) {
        ctx.fillStyle = C.muted;
        ctx.font = `600 13px ${BODY}`;
        spaced(ctx, 'TIED', PAD + 96 + nw, ry + 25, 2);
      }
      const vals = [r.played, r.won, r.drawn, r.lost, r.diff === undefined ? '' : r.diff > 0 ? `+${r.diff}` : String(r.diff), r.points];
      vals.forEach((v, j) => {
        ctx.fillStyle = j === 5 ? goldLight : C.text;
        ctx.font = j === 5 ? `900 19px ${HEAD}` : `600 20px ${BODY}`;
        ctx.textAlign = 'center';
        ctx.fillText(String(v), cols[j].x, ry + 26);
        ctx.textAlign = 'left';
      });
      const form = r.form.slice(-5);
      form.forEach((f, j) => {
        const fx = 1112 - (form.length * 18) / 2 + j * 18;
        ctx.fillStyle = f === 'W' ? '#3fbf8f' : f === 'L' ? C.accent : C.muted;
        ctx.fillRect(fx, ry + 11, 14, 14);
        ctx.fillStyle = '#0b0c0e';
        ctx.font = `700 11px ${BODY}`;
        ctx.textAlign = 'center';
        ctx.fillText(f, fx + 7, ry + 22);
        ctx.textAlign = 'left';
      });
      if (q && i === q - 1 && i < spec.standings!.rows.length - 1) {
        ctx.fillStyle = hexA(gold, 0.7);
        ctx.fillRect(PAD, ry + 37.5, W - PAD * 2, 1.5);
      }
    });
    y += spec.standings.rows.length * 40 + 12;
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

/** Text where *stars* mark highlighted runs. */
function richLine(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, align: 'left' | 'right', base: string, hi: string) {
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

function drawTile(ctx: CanvasRenderingContext2D, t: CardTile, x: number, y: number, w: number, h: number, C: CardSpec['colours'], gold: string) {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, mix(C.surface, '#ffffff', 0.04));
  g.addColorStop(1, mix(C.surface, '#000000', 0.15));
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  const tg = ctx.createLinearGradient(x, 0, x + w, 0);
  tg.addColorStop(0, hexA(gold, 0));
  tg.addColorStop(0.5, hexA(gold, 0.55));
  tg.addColorStop(1, hexA(gold, 0));
  ctx.fillStyle = tg;
  ctx.fillRect(x, y, w, 2);

  if (t.label) {
    ctx.fillStyle = mix(C.muted, C.bg, 0.3);
    ctx.font = `700 11px ${BODY}`;
    spaced(ctx, t.label.toUpperCase(), x + w / 2, y + 17, 3.3, 'center');
  }
  const midY = y + (t.label ? 44 : 38);
  const r = t.result;
  const centre = r ? r.centre : 'VS';
  ctx.font = `900 15px ${HEAD}`;
  const cw = Math.max(40, ctx.measureText(centre).width + 18);
  const cx = x + w / 2;
  const played = !!r;
  ctx.fillStyle = played ? hexA(gold, 0.14) : hexA(C.accent, 0.1);
  ctx.fillRect(cx - cw / 2, midY - 15, cw, 28);
  ctx.strokeStyle = played ? hexA(gold, 0.6) : hexA(C.accent, 0.55);
  ctx.strokeRect(cx - cw / 2 + 0.5, midY - 14.5, cw - 1, 27);
  ctx.fillStyle = played ? mix(gold, '#ffffff', 0.35) : C.accent;
  ctx.textAlign = 'center';
  ctx.fillText(centre, cx, midY + 5);
  ctx.textAlign = 'left';

  const sideW = (w - cw) / 2 - 18;
  const drawSide = (s: CardSide, side: 'a' | 'b') => {
    const won = r && r.winner === side;
    const lost = r && r.winner && r.winner !== 'draw' && r.winner !== side;
    const name = s.name.toUpperCase();
    fit(ctx, name, (z) => `700 ${z}px ${BODY}`, 23, 12, sideW - 22, 0.7);
    ctx.fillStyle = won ? mix(gold, '#ffffff', 0.35) : lost ? mix(C.muted, C.bg, 0.25) : C.text;
    if (side === 'a') {
      diamond(ctx, x + 18, midY, 6, lost ? hexA(s.colour, 0.45) : s.colour);
      spaced(ctx, name, x + 32, midY + 8, 0.7);
    } else {
      diamond(ctx, x + w - 18, midY, 6, lost ? hexA(s.colour, 0.45) : s.colour);
      spaced(ctx, name, x + w - 32, midY + 8, 0.7, 'right');
    }
    if (won) {
      ctx.fillStyle = gold;
      ctx.font = `700 10px ${BODY}`;
      if (side === 'a') spaced(ctx, 'VICTORY', x + 32, midY - 13, 2.5);
      else spaced(ctx, 'VICTORY', x + w - 32, midY - 13, 2.5, 'right');
    }
  };
  drawSide(t.a, 'a');
  drawSide(t.b, 'b');
  const foot = r?.note ?? t.when;
  if (foot) {
    ctx.fillStyle = C.muted;
    ctx.font = `600 13px ${BODY}`;
    spaced(ctx, foot.toUpperCase(), cx, y + h - 10, 1.6, 'center');
  }
}

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the image'))), 'image/png'));
}
