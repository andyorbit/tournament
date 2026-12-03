import { useEffect, useRef, useState } from 'react';
import { api, del, mediaUrl, put, useApi } from '../../lib/api';
import { useApp } from '../../lib/app';
import { ALLOWED_FONTS, DEFAULT_THEME, type ThemeTokens } from '../../../shared/defaults';
import { applyTheme, artUrl, contrast, mergeTheme } from '../../lib/theme';
import { bytes } from '../../lib/format';
import { Avatar, Confirm, ErrorState, Icon, Loading, SectionTitle, Sigil } from '../../components/ui';
import { MediaPicker, Uploader } from '../../components/media';
import type { MediaItem } from '../../lib/types';

const COLOR_KEYS: [keyof ThemeTokens, string][] = [
  ['primary', 'Primary (gold)'],
  ['secondary', 'Secondary (bronze)'],
  ['accent', 'Accent'],
  ['bg', 'Background'],
  ['surface', 'Panels'],
  ['text', 'Text'],
  ['textMuted', 'Muted text'],
];
const ART_KEYS: [keyof ThemeTokens, string][] = [
  ['heroArt', 'Homepage / tournament banner'],
  ['logo', 'Logo & favicon'],
  ['victoryArt', 'Victory artwork'],
  ['defeatArt', 'Defeat artwork'],
  ['trophyArt', 'Trophy'],
  ['defaultAvatar', 'Default player avatar'],
];

const PRESETS: Record<string, Partial<ThemeTokens>> = {
  'Grimdark gold': {},
  'Ice & steel': { primary: '#9fc6e0', secondary: '#4d6b80', accent: '#d0573c', bg: '#0a0e12', surface: '#141b22', heroArt: 'art:frost' },
  'Necrotic green': { primary: '#4fe3a6', secondary: '#1f7a58', accent: '#b8ffdf', bg: '#070b09', surface: '#111a15', heroArt: 'art:necro' },
  'Forge red': { primary: '#e05a3a', secondary: '#7a2a1c', accent: '#f2c14e', bg: '#0e0808', surface: '#1b1110', heroArt: 'art:forge' },
};

/**
 * Edits design tokens (never raw CSS). Live preview applies to the whole site while editing.
 * `level` decides inheritance: tournament overrides game overrides global.
 */
export function ThemeEditor({ level, initial, inheritFrom, onSave }: { level: 'global' | 'game' | 'tournament'; initial: Partial<ThemeTokens>; inheritFrom?: Partial<ThemeTokens>; onSave: (t: Partial<ThemeTokens>) => Promise<void> }) {
  const { site, setThemeOverride, toast } = useApp();
  const [t, setT] = useState<Partial<ThemeTokens>>(initial ?? {});
  const [preview, setPreview] = useState(false);
  const [picker, setPicker] = useState<keyof ThemeTokens | null>(null);
  const base = level === 'global' ? DEFAULT_THEME : mergeTheme(site?.theme, inheritFrom);
  const eff = mergeTheme(base, t);
  useEffect(() => {
    if (preview) setThemeOverride(level === 'global' ? eff : { ...inheritFrom, ...t });
  }, [preview, t]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setThemeOverride(null), [setThemeOverride]);
  const set = (k: keyof ThemeTokens, v: unknown) => setT({ ...t, [k]: v });
  const reset = (k: keyof ThemeTokens) => {
    const n = { ...t };
    delete n[k];
    setT(n);
  };
  const c1 = contrast(eff.text, eff.bg);
  const c2 = contrast(eff.textMuted, eff.surface);
  const c3 = contrast(eff.primary, eff.surface);
  const inherited = (k: keyof ThemeTokens) => level !== 'global' && t[k] === undefined;
  return (
    <section className="plate">
      <SectionTitle as="h3" right={<label className="check"><input type="checkbox" checked={preview} onChange={(e) => { setPreview(e.target.checked); if (!e.target.checked) setThemeOverride(null); }} /> Live preview</label>}>
        {level === 'global' ? 'Site theme' : level === 'game' ? 'Game theme (overrides the site theme)' : 'Tournament theme (overrides the game theme)'}
      </SectionTitle>
      {level !== 'global' && <p className="small muted">Leave a value unset to inherit it. Inherited values are shown faded.</p>}
      <div className="row" style={{ marginBottom: '1rem' }}>
        <span className="ui small muted">Presets:</span>
        {Object.entries(PRESETS).map(([n, p]) => (
          <button key={n} className="btn sm" onClick={() => setT(level === 'global' ? { ...DEFAULT_THEME, ...p } : { ...t, ...p })}>
            {n}
          </button>
        ))}
      </div>
      <div className="grid grid-2">
        <div className="stack">
          {level === 'global' && (
            <div className="field">
              <label htmlFor="sn">Website name</label>
              <input id="sn" type="text" maxLength={60} value={eff.siteName} onChange={(e) => set('siteName', e.target.value)} />
            </div>
          )}
          <div className="grid grid-2">
            {COLOR_KEYS.map(([k, label]) => (
              <div key={k} className="field" style={{ opacity: inherited(k) ? 0.6 : 1 }}>
                <label htmlFor={`c-${k}`}>{label}</label>
                <div className="row nowrap">
                  <input id={`c-${k}`} type="color" value={eff[k] as string} onChange={(e) => set(k, e.target.value)} />
                  <input type="text" value={eff[k] as string} onChange={(e) => /^#[0-9a-f]{6}$/i.test(e.target.value) && set(k, e.target.value)} aria-label={`${label} hex`} style={{ width: 110 }} />
                  {level !== 'global' && t[k] !== undefined && (
                    <button className="btn sm ghost" onClick={() => reset(k)}>
                      inherit
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <div className="small">
            Contrast: text {c1.toFixed(1)}:1 {c1 < 4.5 ? <span className="badge bad">below AA</span> : <span className="badge ok">AA</span>} · muted {c2.toFixed(1)}:1 {c2 < 4.5 ? <span className="badge warn">low</span> : <span className="badge ok">AA</span>} · accent {c3.toFixed(1)}:1 {c3 < 3 ? <span className="badge warn">low</span> : <span className="badge ok">OK</span>}
          </div>
          <div className="grid grid-2">
            <div className="field">
              <label htmlFor="hf">Heading font</label>
              <select id="hf" value={eff.headingFont} onChange={(e) => set('headingFont', e.target.value)}>
                {ALLOWED_FONTS.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="bf">Body font</label>
              <select id="bf" value={eff.bodyFont} onChange={(e) => set('bodyFont', e.target.value)}>
                {ALLOWED_FONTS.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="bs">Base text size: {eff.baseSize}px</label>
              <input id="bs" type="range" min={14} max={20} value={eff.baseSize} onChange={(e) => set('baseSize', +e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="rad">Corner radius: {eff.radius}px</label>
              <input id="rad" type="range" min={0} max={16} value={eff.radius} onChange={(e) => set('radius', +e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="ov">Image overlay darkness: {Math.round(eff.overlay * 100)}%</label>
              <input id="ov" type="range" min={0} max={0.95} step={0.05} value={eff.overlay} onChange={(e) => set('overlay', +e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cs">Panel style</label>
              <select id="cs" value={eff.cardStyle} onChange={(e) => set('cardStyle', e.target.value)}>
                <option value="plate">Armoured plate (chamfered)</option>
                <option value="flat">Flat</option>
                <option value="glass">Glass</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="mo">Mode</label>
              <select id="mo" value={eff.mode} onChange={(e) => set('mode', e.target.value)}>
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="gs">Gallery layout</label>
              <select id="gs" value={eff.galleryStyle} onChange={(e) => set('galleryStyle', e.target.value)}>
                <option value="masonry">Masonry (keeps aspect ratios)</option>
                <option value="grid">Even grid</option>
              </select>
            </div>
          </div>
        </div>
        <div className="stack">
          <ThemePreview t={eff} />
          <div className="grid grid-2">
            {ART_KEYS.filter(([k]) => level === 'global' || ['heroArt', 'victoryArt', 'defeatArt', 'trophyArt'].includes(k)).map(([k, label]) => (
              <div key={k} className="stack-sm" style={{ opacity: inherited(k) ? 0.6 : 1 }}>
                <span className="ui tiny muted">{label}</span>
                <button className="media-tile" onClick={() => setPicker(k)} aria-label={`Change ${label}`}>
                  <img src={artUrl(eff[k] as string, 'medium')} alt="" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="row" style={{ marginTop: '1rem', justifyContent: 'flex-end' }}>
        <button className="btn ghost" onClick={() => { setT(initial ?? {}); setThemeOverride(null); setPreview(false); }}>
          Cancel changes
        </button>
        <button className="btn" onClick={() => setT(level === 'global' ? { ...DEFAULT_THEME } : {})}>
          {level === 'global' ? 'Restore defaults' : 'Inherit everything'}
        </button>
        <button
          className="btn primary"
          onClick={async () => {
            try {
              await onSave(t);
              toast('Theme saved');
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          }}
        >
          Save theme
        </button>
      </div>
      {picker && <MediaPicker onPick={(r) => { set(picker, r); setPicker(null); }} onClose={() => setPicker(null)} />}
    </section>
  );
}

/** Self-contained preview card rendered with the edited tokens only. */
function ThemePreview({ t }: { t: ThemeTokens }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) applyTheme(t, ref.current);
  }, [t]);
  return (
    <div ref={ref} style={{ background: 'var(--bg)', color: 'var(--text)', fontFamily: 'var(--font-body)', fontSize: 'var(--base-size)', border: '1px solid var(--line)' }} aria-label="Theme preview">
      <div className="hero small" style={{ minHeight: 160 }}>
        <div className="art" style={{ backgroundImage: `url(${artUrl(t.heroArt)})` }} />
        <div style={{ padding: '1rem', width: '100%' }}>
          <div className="kicker">Preview</div>
          <h2 style={{ fontFamily: 'var(--font-heading)', textTransform: 'uppercase', margin: 0 }}>{t.siteName}</h2>
        </div>
      </div>
      <div style={{ padding: '1rem' }} className="stack-sm">
        <div className="plate tight">
          <div className="row between">
            <span className="who">
              <Avatar name="Player" size={32} /> <strong>Valerius</strong> <Sigil preset="shield" colour="#3b6db3" size={16} />
            </span>
            <span className="pos p1" style={{ color: 'var(--primary)' }}>
              12 pts
            </span>
          </div>
          <p className="small muted" style={{ margin: '6px 0 0' }}>
            Muted text on a panel.
          </p>
        </div>
        <div className="row">
          <button className="btn primary sm">Primary</button>
          <button className="btn sm">Secondary</button>
          <span className="badge live">Live</span>
        </div>
      </div>
    </div>
  );
}

export function Branding() {
  const { site, reloadSite } = useApp();
  if (!site) return <Loading />;
  return (
    <div className="stack">
      <h1 style={{ fontSize: '2rem' }}>Branding</h1>
      <p className="muted">Changes here apply site-wide. Games and tournaments can override any value from their own admin pages. Use your own screenshots or official art you're allowed to use — upload it to the media library and pick it here.</p>
      <ThemeEditor
        level="global"
        initial={site.theme}
        onSave={async (theme) => {
          await put('/api/site/theme', theme);
          await reloadSite();
        }}
      />
    </div>
  );
}

export function MediaLibrary() {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [collection, setCollection] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const list = useApi<{ media: (MediaItem & { category: string; original_filename: string; size: number; refs: number; tags: string[]; collection: string | null; uploader: string })[]; collections: string[] }>(`/api/media?q=${encodeURIComponent(q)}&category=${cat}&collection=${encodeURIComponent(collection)}`);
  const usage = useApi<{ byCategory: { category: string; n: number; bytes: number }[]; byUser: { name: string; n: number; bytes: number }[]; deleted: { n: number; bytes: number }; limits: { storageWarnBytes: number }; note: string }>('/api/media/usage');
  const { toast } = useApp();
  const [deleting, setDeleting] = useState<{ id: string; refs: string[] } | null>(null);
  const [replace, setReplace] = useState<string | null>(null);
  const [bulk, setBulk] = useState({ collection: '', tag: '' });
  const total = usage.data?.byCategory.reduce((a, c) => a + c.bytes, 0) ?? 0;
  return (
    <div className="stack">
      <h1 style={{ fontSize: '2rem' }}>Media library</h1>
      {usage.data && (
        <section className="plate">
          <SectionTitle as="h3">Storage</SectionTitle>
          <div className="row" style={{ gap: '2rem' }}>
            <div className="kpi">
              <b>{bytes(total)}</b>
              <span>in use</span>
            </div>
            {usage.data.byCategory.map((c) => (
              <div key={c.category} className="kpi">
                <b>{bytes(c.bytes)}</b>
                <span>
                  {c.category} ({c.n})
                </span>
              </div>
            ))}
            <div className="kpi">
              <b>{bytes(usage.data.deleted.bytes)}</b>
              <span>recently deleted</span>
            </div>
          </div>
          <div className="progress" style={{ marginTop: 10 }} aria-label="Storage against warning threshold">
            <span style={{ width: `${Math.min(100, (total / usage.data.limits.storageWarnBytes) * 100)}%` }} />
          </div>
          <p className="tiny muted">{usage.data.note} Warning threshold: {bytes(usage.data.limits.storageWarnBytes)}.</p>
        </section>
      )}
      <section className="plate">
        <Uploader entityType="library" entityId="library" role="library" accept="image/*" label="Upload artwork" onDone={() => list.reload()} />
      </section>
      <div className="row">
        <input type="search" placeholder="Search filename, caption or tag" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" style={{ maxWidth: 320 }} />
        <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category" style={{ width: 'auto' }}>
          <option value="">All types</option>
          {['image', 'video', 'replay', 'document', 'config'].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select value={collection} onChange={(e) => setCollection(e.target.value)} aria-label="Collection" style={{ width: 'auto' }}>
          <option value="">All collections</option>
          {list.data?.collections.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <a className="btn sm" href="/api/media/inventory.csv">
          Inventory CSV
        </a>
      </div>
      {sel.size > 0 && (
        <div className="notice row">
          <strong>{sel.size} selected</strong>
          <input type="text" placeholder="Move to collection" value={bulk.collection} onChange={(e) => setBulk({ ...bulk, collection: e.target.value })} style={{ width: 200 }} aria-label="Collection" />
          <input type="text" placeholder="Add tag" value={bulk.tag} onChange={(e) => setBulk({ ...bulk, tag: e.target.value })} style={{ width: 160 }} aria-label="Tag" />
          <button className="btn sm" onClick={async () => { await api('/api/media/bulk', { body: { ids: [...sel], collection: bulk.collection || undefined, addTags: bulk.tag ? [bulk.tag] : undefined } }); toast('Updated'); setSel(new Set()); list.reload(); }}>
            Apply
          </button>
          <button className="btn sm ghost" onClick={() => setSel(new Set())}>
            Clear
          </button>
        </div>
      )}
      {list.loading ? (
        <Loading />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : (
        <div className="media-grid">
          {list.data!.media.map((m) => (
            <div key={m.id} className={`media-tile ${sel.has(m.id) ? 'sel' : ''}`}>
              <button style={{ all: 'unset', cursor: 'pointer', display: 'block', width: '100%' }} onClick={() => setSel((s) => { const n = new Set(s); n.has(m.id) ? n.delete(m.id) : n.add(m.id); return n; })} aria-pressed={sel.has(m.id)} aria-label={`Select ${m.original_filename}`}>
                {m.category === 'image' ? <img src={mediaUrl(m.id, 'thumb')!} alt={m.alt_text ?? ''} loading="lazy" /> : <div className="file">{m.category}</div>}
              </button>
              <div className="meta" title={m.original_filename}>
                {m.caption ?? m.original_filename}
                <div className="tiny muted">
                  {bytes(m.size)} · {m.refs} use{m.refs === 1 ? '' : 's'} {m.collection ? `· ${m.collection}` : ''}
                </div>
                <div className="row" style={{ gap: 2 }}>
                  <a className="icon-btn" href={`${mediaUrl(m.id, 'original')}?download=1`} aria-label="Download">
                    <Icon name="download" size={16} />
                  </a>
                  {m.category === 'image' && (
                    <button className="icon-btn" onClick={() => setReplace(m.id)} aria-label="Replace file">
                      <Icon name="upload" size={16} />
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    aria-label="Delete"
                    onClick={async () => {
                      const r = await api<{ references: string[] }>(`/api/media/${m.id}/usage`);
                      setDeleting({ id: m.id, refs: r.references });
                    }}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {deleting && (
        <Confirm
          title="Delete this file?"
          danger
          confirmText={deleting.refs.length ? 'Delete anyway' : 'Delete'}
          body={
            deleting.refs.length ? (
              <div>
                <p>This file is still used by:</p>
                <ul>
                  {deleting.refs.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
                <p>Those places will fall back to default artwork. It can be restored for 30 days.</p>
              </div>
            ) : (
              <p>It isn't used anywhere. It can be restored for 30 days.</p>
            )
          }
          onConfirm={async () => {
            await del(`/api/media/${deleting.id}?force=1`);
            list.reload();
            usage.reload();
          }}
          onClose={() => setDeleting(null)}
        />
      )}
      {replace && <ReplaceDialog id={replace} onClose={() => setReplace(null)} onDone={() => { setReplace(null); list.reload(); }} />}
    </div>
  );
}

function ReplaceDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  return (
    <MediaPickerLike onClose={onClose}>
      <p className="small">The new image replaces this one everywhere it's used. To keep old tournaments looking as they were, upload a new file instead and pick it only where you want it.</p>
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        aria-label="Replacement image"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          try {
            const r = await api<{ uploadUrl: string }>('/api/uploads', { body: { filename: f.name, size: f.size, mime: f.type, entityType: 'library', entityId: 'library', role: 'library', replaces: id } });
            await fetch(r.uploadUrl, { method: 'PUT', body: f, headers: { 'content-type': f.type } }).then((x) => { if (!x.ok) throw new Error('Upload failed'); });
            const bmp = await createImageBitmap(f);
            const c = document.createElement('canvas');
            const s = Math.min(1, 480 / bmp.width);
            c.width = bmp.width * s;
            c.height = bmp.height * s;
            c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
            const thumb = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/webp', 0.8));
            if (thumb) await fetch(`${r.uploadUrl}/variant/thumb`, { method: 'PUT', body: thumb, headers: { 'content-type': thumb.type } });
            await api(`${r.uploadUrl}/complete`, { body: {} });
            toast('Replaced');
            onDone();
          } catch (er) {
            toast((er as Error).message, 'error');
          }
        }}
      />
    </MediaPickerLike>
  );
}

function MediaPickerLike({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal plate" role="dialog" aria-modal="true" aria-label="Replace file">
        <div className="row between">
          <h2 style={{ fontSize: '1.2rem', margin: 0 }}>Replace file</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export { MediaPicker };
