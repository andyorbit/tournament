import { DEFAULT_THEME, type ThemeTokens } from '../../shared/defaults';

export const artUrl = (ref: string | null | undefined, variant: 'medium' | 'original' = 'original'): string => {
  if (!ref) return '/art/battlefield.svg';
  if (ref.startsWith('art:')) return `/art/${ref.slice(4).replace(/[^a-z0-9-]/g, '')}.svg`;
  if (ref.startsWith('media:')) return `/media/${ref.slice(6).replace(/[^\w]/g, '')}${variant === 'medium' ? '/medium' : ''}`;
  return '/art/battlefield.svg';
};

const FONT_STACK: Record<string, string> = {
  Cinzel: "'Cinzel', Georgia, serif",
  'Barlow Condensed': "'Barlow Condensed', 'Inter', sans-serif",
  Inter: "'Inter', system-ui, sans-serif",
  Georgia: 'Georgia, serif',
  'system-ui': 'system-ui, sans-serif',
};

/** Resolve the inheritance chain: tournament overrides game overrides global. */
export function mergeTheme(...layers: (Partial<ThemeTokens> | null | undefined)[]): ThemeTokens {
  return Object.assign({}, DEFAULT_THEME, ...layers.filter(Boolean));
}

/** Contrast ratio (WCAG) for the editor's accessibility warnings. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const c = hex.replace('#', '').match(/.{2}/g)!.map((x) => parseInt(x, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/** Apply tokens as CSS variables. Only validated token values are used — never arbitrary CSS. */
export function applyTheme(t: ThemeTokens, el: HTMLElement = document.documentElement) {
  const s = el.style;
  s.setProperty('--primary', t.primary);
  s.setProperty('--secondary', t.secondary);
  s.setProperty('--accent', t.accent);
  s.setProperty('--bg', t.bg);
  s.setProperty('--surface', t.surface);
  s.setProperty('--text', t.text);
  s.setProperty('--text-muted', t.textMuted);
  s.setProperty('--font-heading', FONT_STACK[t.headingFont] ?? FONT_STACK.Cinzel);
  s.setProperty('--font-body', FONT_STACK[t.bodyFont] ?? FONT_STACK.Inter);
  s.setProperty('--base-size', `${Math.min(20, Math.max(14, t.baseSize))}px`);
  s.setProperty('--radius', `${t.radius}px`);
  s.setProperty('--overlay', String(t.overlay));
  el.dataset.mode = t.mode;
  el.dataset.card = t.cardStyle;
  if (el === document.documentElement) {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.bg);
  }
}
