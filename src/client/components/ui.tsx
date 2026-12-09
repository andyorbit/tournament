import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { mediaUrl, api, ApiError } from '../lib/api';
import { artUrl } from '../lib/theme';
import { fmtDate, fmtTime, relTime } from '../lib/format';
import type { Match, Participant } from '../lib/types';
import { useApp } from '../lib/app';

/* ---------- Icons (inline, decorative unless labelled) ---------- */
const PATHS: Record<string, string> = {
  home: 'M3 11 12 3l9 8v10h-6v-6H9v6H3z',
  dash: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z',
  swords: 'M4 3l7 7-1.5 1.5L3 5zM20 3l-7 7 1.5 1.5L21 5zM6 14l4 4-3 3-1-1-1.5 1.5L3 20l1.5-1.5L3.5 17.5zM18 14l-4 4 3 3 1-1 1.5 1.5L21 20l-1.5-1.5 1-1z',
  table: 'M3 4h18v16H3zM3 9h18M3 14h18M9 4v16',
  bracket: 'M3 5h5v4H3zM3 15h5v4H3zM16 10h5v4h-5zM8 7h3v10H8M11 12h5',
  live: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3-6 7-6s7 2 7 6M17 11a3 3 0 1 0 0-6M18 15c2.5.5 4 2.5 4 6',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  crown: 'M3 7l4 4 5-7 5 7 4-4-2 12H5z',
  image: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15 9a1.5 1.5 0 1 0 0-.01',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  cog: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1-3-2 .5-1.5-1.5.5-2-3-1-1 2h-2l-1-2-3 1 .5 2L6 7.5 4 7 3 10l2 1v2l-2 1 1 3 2-.5 1.5 1.5-.5 2 3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z',
  menu: 'M3 6h18M3 12h18M3 18h18',
  close: 'M5 5l14 14M19 5 5 19',
  check: 'M4 12l5 5L20 6',
  calendar: 'M4 5h16v15H4zM4 10h16M9 3v4M15 3v4',
  discord: 'M8 7c2.5-1 5.5-1 8 0l1.5 9c-1.5 1.2-3 1.8-4.5 2l-1-1.5h-0l-1 1.5c-1.5-.2-3-.8-4.5-2zM9.5 12.5h.01M14.5 12.5h.01',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  flag: 'M5 21V4h11l-2 4 2 4H5',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7L11.5 7M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5',
  play: 'M7 4l13 8-13 8z',
  zoomin: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5M8 11h6M11 8v6',
  zoomout: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5M8 11h6',
};
export function Icon({ name, size = 20, label }: { name: keyof typeof PATHS | string; size?: number; label?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
      <path d={PATHS[name] ?? PATHS.star} />
    </svg>
  );
}

/* ---------- Faction sigils: original geometric marks keyed by preset ---------- */
export function Sigil({ preset, colour, size = 22, label, mediaId }: { preset?: string | null; colour?: string | null; size?: number; label?: string | null; mediaId?: string | null }) {
  const c = colour ?? 'var(--primary)';
  const style = { ['--s' as string]: `${size}px` };
  if (mediaId) return <img className="sigil" style={style} src={mediaUrl(mediaId, 'thumb')!} alt={label ?? ''} title={label ?? undefined} />;
  const shapes: Record<string, ReactNode> = {
    shield: (
      <>
        <path d="M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5z" fill={c} opacity=".25" stroke={c} strokeWidth="1.6" />
        <path d="M12 6v12M8 9.5h8" stroke={c} strokeWidth="2" />
        <path d="M5 4.5 2 3M19 4.5 22 3" stroke={c} strokeWidth="1.2" />
      </>
    ),
    jaw: (
      <>
        <path d="M3 8l3-4h12l3 4-2 10H5z" fill={c} opacity=".25" stroke={c} strokeWidth="1.6" />
        <path d="M6 13l2 3 2-3 2 3 2-3 2 3 2-3" stroke={c} strokeWidth="1.6" fill="none" />
        <circle cx="9" cy="8.5" r="1.3" fill={c} />
        <circle cx="15" cy="8.5" r="1.3" fill={c} />
      </>
    ),
    monolith: (
      <>
        <path d="M12 2l8 20H4z" fill={c} opacity=".22" stroke={c} strokeWidth="1.6" />
        <path d="M12 9v9" stroke={c} strokeWidth="2.4" />
        <circle cx="12" cy="7.2" r="1.4" fill={c} />
      </>
    ),
    cog: (
      <>
        <path d="M12 3l1.6 2.3 2.7-.8.4 2.8 2.7 1-1.2 2.6 1.8 2.1-2.4 1.5.2 2.8-2.8.1L13.6 20h-3.2L9 17.4l-2.8-.1.2-2.8L4 13l1.8-2.1L4.6 8.3l2.7-1 .4-2.8 2.7.8z" fill={c} opacity=".22" stroke={c} strokeWidth="1.3" />
        <circle cx="12" cy="12" r="3.4" stroke={c} strokeWidth="1.6" fill="none" />
        <circle cx="12" cy="12" r="1.2" fill={c} />
      </>
    ),
  };
  return (
    <svg className="sigil" style={style} viewBox="0 0 24 24" role={label ? 'img' : undefined} aria-label={label ?? undefined} aria-hidden={label ? undefined : true}>
      {label && <title>{label}</title>}
      {shapes[preset ?? ''] ?? (
        <>
          <path d="M12 2l9 10-9 10-9-10z" fill={c} opacity=".22" stroke={c} strokeWidth="1.6" />
          <circle cx="12" cy="12" r="2.5" fill={c} />
        </>
      )}
    </svg>
  );
}

export function Avatar({ mediaId, name, size = 40, ring }: { mediaId?: string | null; name?: string | null; size?: number; ring?: string | null }) {
  const { site } = useApp();
  const src = mediaId ? mediaUrl(mediaId, size > 96 ? 'medium' : 'thumb')! : artUrl(site?.theme.defaultAvatar ?? 'art:avatar');
  return (
    <span className="avatar" style={{ ['--s' as string]: `${size}px`, ['--ring' as string]: ring ?? undefined }}>
      <img src={src} alt={name ? `${name}` : ''} loading="lazy" width={size} height={size} />
    </span>
  );
}

/** A participant's picture: their portrait, or for a 2v2 team both players' portraits overlapping. */
export function PartAvatar({ p, size = 40 }: { p: Pick<Participant, 'avatar_media_id' | 'display_name' | 'faction_colour' | 'members'> | null | undefined; size?: number }) {
  const m = p?.members;
  if (!m?.length) return <Avatar mediaId={p?.avatar_media_id} name={p?.display_name} size={size} ring={p?.faction_colour} />;
  const s = Math.round(size * 0.74);
  return (
    <span className="team-avatar" style={{ width: size, height: size }} title={m.map((x) => x.display_name).join(' & ')}>
      <span style={{ left: 0, top: 0 }}>
        <Avatar mediaId={m[0].avatar_media_id} name={m[0].display_name} size={s} ring={m[0].faction_colour} />
      </span>
      {m[1] && (
        <span style={{ right: 0, bottom: 0 }}>
          <Avatar mediaId={m[1].avatar_media_id} name={m[1].display_name} size={s} ring={m[1].faction_colour} />
        </span>
      )}
    </span>
  );
}

export function PlayerChip({ p, size = 40, link = true, sub }: { p: Pick<Participant, 'player_id' | 'display_name' | 'avatar_media_id' | 'faction_name' | 'faction_preset' | 'faction_colour' | 'members'> | null | undefined; size?: number; link?: boolean; sub?: ReactNode }) {
  if (!p) return <span className="muted">To be decided</span>;
  const name = link ? <Link to={`/players/${p.player_id}`}>{p.display_name}</Link> : p.display_name;
  return (
    <span className="who">
      <PartAvatar p={p} size={size} />
      <span style={{ minWidth: 0 }}>
        <span className="row nowrap" style={{ gap: '0.35rem' }}>
          <span className="name">{name}</span>
          {p.faction_name && <Sigil preset={p.faction_preset} colour={p.faction_colour} size={16} label={p.faction_name} />}
        </span>
        {sub && <span className="small muted">{sub}</span>}
      </span>
    </span>
  );
}

/* ---------- States ---------- */
export const Loading = ({ label = 'Loading' }: { label?: string }) => (
  <div className="state" role="status" aria-live="polite">
    <div className="skeleton" style={{ height: 14, width: 220, margin: '0 auto 10px' }} />
    <div className="skeleton" style={{ height: 14, width: 160, margin: '0 auto' }} />
    <span className="sr-only">{label}…</span>
  </div>
);

export function ErrorState({ error, retry }: { error: ApiError | Error | null; retry?: () => void }) {
  const e = error as ApiError;
  if (e?.status === 401)
    return (
      <div className="state">
        <h2>Members only</h2>
        <p>Please sign in to see this.</p>
        <Link className="btn primary" to={`/login?next=${encodeURIComponent(location.pathname)}`}>
          Sign in
        </Link>
      </div>
    );
  if (e?.status === 403)
    return (
      <div className="state">
        <h2>Not permitted</h2>
        <p>{e.message}</p>
      </div>
    );
  if (e?.status === 404)
    return (
      <div className="state">
        <h2>Not found</h2>
        <p>{e.message}</p>
        <Link to="/">Return home</Link>
      </div>
    );
  return (
    <div className="state" role="alert">
      <h2>Something went wrong</h2>
      <p>{error?.message}</p>
      {retry && (
        <button className="btn" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

export const Empty = ({ title, children, icon = 'flag' }: { title: string; children?: ReactNode; icon?: string }) => (
  <div className="state">
    <div style={{ color: 'var(--primary)', marginBottom: 8, display: 'flex', justifyContent: 'center' }}>
      <Icon name={icon} size={34} />
    </div>
    <h3 style={{ color: 'var(--text)' }}>{title}</h3>
    {children}
  </div>
);

export const SectionTitle = ({ children, right, as: H = 'h2' }: { children: ReactNode; right?: ReactNode; as?: 'h2' | 'h3' }) => (
  <div className="section-title">
    <span className="ornament" aria-hidden />
    <H>{children}</H>
    {right && <div className="row">{right}</div>}
  </div>
);

/* ---------- Modal + confirm ---------- */
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the latest onClose without re-running the focus effect on every parent render.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus();
    };
  }, []);
  // Rendered at page level so panels with clipping or transforms never trap the dialog.
  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal plate ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="row between" style={{ marginBottom: '0.75rem' }}>
          <h2 style={{ margin: 0, fontSize: '1.2rem' }}>{title}</h2>
          <button className="icon-btn" data-close onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Confirm({ title, body, confirmText = 'Confirm', danger, typeToConfirm, onConfirm, onClose }: { title: string; body: ReactNode; confirmText?: string; danger?: boolean; typeToConfirm?: string; onConfirm: () => Promise<void> | void; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="stack">
        <div>{body}</div>
        {typeToConfirm && (
          <div className="field">
            <label htmlFor="confirm-type">Type “{typeToConfirm}” to confirm</label>
            <input id="confirm-type" type="text" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
        )}
        {err && <div className="notice bad">{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn ${danger ? 'danger' : 'primary'}`}
            disabled={busy || (!!typeToConfirm && typed !== typeToConfirm)}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await onConfirm();
                onClose();
              } catch (e) {
                setErr((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Working…' : confirmText}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- Time ---------- */
export function useNow(interval = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(t);
  }, [interval]);
  return now;
}

export function Countdown({ to }: { to: string }) {
  const now = useNow(1000);
  const ms = Date.parse(to) - now;
  if (ms <= 0) return <span className="countdown">Now</span>;
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return (
    <span className="countdown num" aria-label={`Starts in ${d} days ${h} hours ${m} minutes`}>
      {d > 0 && (
        <>
          {d}
          <small>d</small>{' '}
        </>
      )}
      {h}
      <small>h</small> {String(m).padStart(2, '0')}
      <small>m</small>
      {d === 0 && (
        <>
          {' '}
          {String(s).padStart(2, '0')}
          <small>s</small>
        </>
      )}
    </span>
  );
}

/** Shared match timer computed from the server-stored start time (clock skew corrected). */
export function MatchTimer({ startedAt, limit, skew = 0 }: { startedAt: string; limit: number; skew?: number }) {
  const now = useNow(1000) + skew;
  const secs = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  const mins = secs / 60;
  const cls = mins >= limit ? 'over' : mins >= limit - 5 ? 'near' : '';
  return (
    <div>
      <div className={`timer ${cls}`} role="timer" aria-live="off">
        {String(Math.floor(secs / 60)).padStart(2, '0')}:{String(secs % 60).padStart(2, '0')}
      </div>
      <div className="small muted">
        {cls === 'over' ? `Past the ${limit}-minute limit — players decide the result` : cls === 'near' ? `Approaching the ${limit}-minute limit` : `Limit ${limit} min · organisational timer only`}
      </div>
    </div>
  );
}

export function StatusBadge({ m }: { m: Pick<Match, 'status' | 'scheduled_at' | 'schedule_confirmed'> }) {
  switch (m.status) {
    case 'in_progress':
      return <span className="badge live">Live</span>;
    case 'completed':
      return <span className="badge ok">Final</span>;
    case 'needs_resolution':
      return <span className="badge bad">Draw — needs resolving</span>;
    case 'cancelled':
      return <span className="badge">Cancelled</span>;
    case 'bye':
      return <span className="badge">Bye</span>;
    case 'scheduled':
      return <span className="badge gold">{m.schedule_confirmed ? 'Scheduled' : 'Suggested time'}</span>;
    default:
      return <span className="badge">Unscheduled</span>;
  }
}

export function FormGuide({ form }: { form: ('W' | 'D' | 'L')[] }) {
  const names = { W: 'Win', D: 'Draw', L: 'Loss' };
  return (
    <span className="form" aria-label={`Recent form: ${form.map((f) => names[f]).join(', ') || 'none'}`}>
      {form.map((f, i) => (
        <span key={i} className={`res ${f}`} aria-hidden>
          {f}
        </span>
      ))}
    </span>
  );
}

/* ---------- Match card ---------- */
export function scoreLine(m: Match) {
  if (m.games_a != null && m.games_b != null) return `${m.games_a} – ${m.games_b}`;
  if (m.status !== 'completed') return 'vs';
  if (m.outcome === 'draw' && !m.winner) return 'Draw';
  if (m.outcome?.includes('forfeit')) return 'FF';
  if (m.outcome === 'abandoned') return '—';
  return m.winner === m.participant_a ? '1 – 0' : '0 – 1';
}

export function MatchCard({ m, byId }: { m: Match; byId: Map<string, Participant> }) {
  const a = m.participant_a ? byId.get(m.participant_a) : null;
  const b = m.participant_b ? byId.get(m.participant_b) : null;
  const done = m.status === 'completed';
  const cls = (id: string | null) => (done && m.winner ? (m.winner === id ? 'won' : 'lost') : '');
  const mine = a?.isMe || b?.isMe;
  const label = `${a?.display_name ?? 'To be decided'} versus ${b?.display_name ?? 'To be decided'}${done ? `, ${m.outcome === 'draw' && !m.winner ? 'draw' : `${(m.winner === m.participant_a ? a : b)?.display_name ?? ''} won`}` : ''}`;
  return (
    <Link to={`/matches/${m.id}`} className={`mcard ${m.status === 'in_progress' ? 'live' : ''} ${mine ? 'mine' : ''}`} aria-label={label}>
      <span className={`side a ${cls(m.participant_a)}`}>
        <PartAvatar p={a} size={44} />
        <span className="nm">{a?.display_name ?? 'TBD'}</span>
        {a?.faction_preset && <Sigil preset={a.faction_preset} colour={a.faction_colour} size={14} />}
      </span>
      <span className="mid">
        <div className="sc">{scoreLine(m)}</div>
        <div className="when">{m.status === 'in_progress' ? <span className="badge live">Live</span> : done ? (m.completed_at ? fmtDate(m.completed_at, { day: 'numeric', month: 'short' }) : 'Final') : m.scheduled_at ? `${fmtDate(m.scheduled_at, { weekday: 'short', day: 'numeric' })} ${fmtTime(m.scheduled_at)}` : m.round_label ?? ''}</div>
      </span>
      <span className={`side b ${cls(m.participant_b)}`}>
        <PartAvatar p={b} size={44} />
        <span className="nm">{b?.display_name ?? 'TBD'}</span>
        {b?.faction_preset && <Sigil preset={b.faction_preset} colour={b.faction_colour} size={14} />}
      </span>
    </Link>
  );
}

/* ---------- Safe Markdown subset: no HTML is ever interpreted ---------- */
function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|https?:\/\/[^\s<]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${keyBase}-${i++}`;
    if (t.startsWith('**')) out.push(<strong key={k}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else if (t.startsWith('*')) out.push(<em key={k}>{t.slice(1, -1)}</em>);
    else
      out.push(
        <a key={k} href={t} target="_blank" rel="noopener noreferrer nofollow">
          {t.length > 60 ? t.slice(0, 57) + '…' : t}
        </a>,
      );
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function youtubeId(url: string): string | null {
  const m = url.match(/^https:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([\w-]{11})/);
  return m ? m[1] : null;
}

export function Markdown({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  return (
    <div className="prose">
      {blocks.map((b, i) => {
        const yt = youtubeId(b.trim());
        if (yt) return <iframe key={i} className="video-embed" src={`https://www.youtube-nocookie.com/embed/${yt}`} title="Embedded YouTube video" allow="encrypted-media; picture-in-picture" allowFullScreen loading="lazy" sandbox="allow-scripts allow-same-origin allow-presentation" />;
        if (b.startsWith('> ')) return <blockquote key={i}>{inline(b.replace(/^> /gm, ''), `q${i}`)}</blockquote>;
        if (/^[-*] /m.test(b) && b.split('\n').every((l) => /^[-*] /.test(l)))
          return (
            <ul key={i}>
              {b.split('\n').map((l, j) => (
                <li key={j}>{inline(l.slice(2), `l${i}-${j}`)}</li>
              ))}
            </ul>
          );
        return (
          <p key={i}>
            {b.split('\n').map((line, j) => (
              <span key={j}>
                {j > 0 && <br />}
                {inline(line, `p${i}-${j}`)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

/* ---------- Reactions ---------- */
const EMOJI = ['🔥', '⚔️', '💀', '👑', '😂', '👏'];
export function Reactions({ entityType, entityId, initial }: { entityType: string; entityId: string; initial: { emoji: string; n: number; mine: number }[] }) {
  const { me } = useApp();
  const [state, setState] = useState(initial);
  useEffect(() => setState(initial), [initial]);
  const toggle = async (emoji: string) => {
    const r = await api<{ active: boolean }>('/api/reactions', { body: { entityType, entityId, emoji } });
    setState((s) => {
      const ex = s.find((x) => x.emoji === emoji);
      if (!ex) return [...s, { emoji, n: 1, mine: 1 }];
      return s.map((x) => (x.emoji === emoji ? { ...x, n: x.n + (r.active ? 1 : -1), mine: r.active ? 1 : 0 } : x)).filter((x) => x.n > 0);
    });
  };
  const shown = me?.user ? EMOJI : state.map((s) => s.emoji);
  return (
    <div className="reactions">
      {shown.map((e) => {
        const s = state.find((x) => x.emoji === e);
        return (
          <button key={e} aria-pressed={!!s?.mine} onClick={() => me?.user && toggle(e)} disabled={!me?.user} aria-label={`React ${e}${s ? `, ${s.n}` : ''}`}>
            {e} {s ? s.n : ''}
          </button>
        );
      })}
    </div>
  );
}

export const When = ({ iso }: { iso: string }) => (
  <time dateTime={iso} title={new Date(iso).toLocaleString('en-GB')}>
    {relTime(iso)}
  </time>
);

export function Crumbs({ items }: { items: { to?: string; label: string }[] }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      {items.map((it, i) => (
        <span key={i}>
          {i > 0 && <span aria-hidden>›</span>}
          {it.to ? <Link to={it.to}>{it.label}</Link> : <span aria-current="page">{it.label}</span>}
        </span>
      ))}
    </nav>
  );
}

export const statusLabel = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
