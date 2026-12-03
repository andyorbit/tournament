import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, del, mediaUrl, put, useApi } from '../lib/api';
import { useApp } from '../lib/app';
import { artUrl } from '../lib/theme';
import { bytes, fmtDate, fmtDateTime, fmtTime, tzAbbr } from '../lib/format';
import type { Match, MediaItem, Participant } from '../lib/types';
import { Avatar, Confirm, Countdown, Crumbs, ErrorState, Icon, Loading, Markdown, MatchTimer, Reactions, SectionTitle, Sigil, StatusBadge, When, scoreLine } from '../components/ui';
import { ReportResult, Reschedule } from '../components/matchActions';
import { Gallery, Lightbox, Uploader } from '../components/media';

interface MatchData {
  match: Match & { reported_by: string | null };
  tournament: { id: string; slug: string; name: string; status: string; gameVersion: string | null; heroMediaId: string | null; config: { heroLock?: boolean } };
  stage: { name: string; type: string; config: { maxDurationMinutes?: number; drawResolution?: string } } | null;
  game: { id: string; name: string; terminology: Record<string, string>; features: { score?: boolean } } | null;
  a: Participant | null;
  b: Participant | null;
  heroes: { id: string; name: string; faction_id: string | null; portrait_media_id: string | null; status: string }[];
  maps: { id: string; name: string; image_media_id: string | null; status: string }[];
  gallery: MediaItem[];
  attachments: { attachment_id: string; id: string; mime: string; size: number; category: string; original_filename: string; caption: string | null; created_at: string; uploader: string | null; created_by: string }[];
  notes: { id: string; kind: string; body: string; created_at: string; updated_at: string; author_id: string; author: string | null; avatar: string | null }[];
  reactions: { entity_type: string; entity_id: string; emoji: string; n: number; mine: number }[];
  history: { previous: string; next: string; created_at: string; who: string | null }[];
  games: { game_number: number; winner: string }[];
  h2h: { id: string; completed_at: string; tournament: string; round_label: string; winner_player: string | null; outcome: string }[];
  roomUrl: string | null;
  discordUrl: string | null;
  canEdit: boolean;
  canModerate: boolean;
  serverTime: string;
}

export default function MatchPage() {
  const { id } = useParams();
  const q = useApi<MatchData>(`/api/matches/${id}`, { poll: 20000 });
  const { me, site, toast, isRole } = useApp();
  const [report, setReport] = useState(false);
  const [resched, setResched] = useState(false);
  const [confirm, setConfirm] = useState<null | 'reset' | 'cancel'>(null);
  const [cover, setCover] = useState<number | null>(null);
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  const d = q.data;
  const m = d.match;
  const a = d.a;
  const b = d.b;
  const done = m.status === 'completed';
  const term = d.game?.terminology ?? {};
  const heroName = (hid: string | null) => d.heroes.find((h) => h.id === hid);
  const map = d.maps.find((x) => x.id === m.map_id);
  const featured = d.gallery.find((g) => g.featured) ?? d.gallery[0];
  const coverArt = featured ? mediaUrl(featured.id, 'original') : d.tournament.heroMediaId ? mediaUrl(d.tournament.heroMediaId) : artUrl(done ? (m.winner ? site?.theme.victoryArt : site?.theme.defeatArt) : site?.theme.heroArt);
  const mySide = a?.isMe ? 'a' : b?.isMe ? 'b' : null;
  const winnerP = m.winner === m.participant_a ? a : m.winner === m.participant_b ? b : null;
  const resultText = !done ? null : m.outcome === 'abandoned' ? 'Abandoned' : m.outcome === 'draw' && !m.winner ? 'Draw' : `${winnerP?.display_name} ${m.outcome?.includes('forfeit') ? 'wins by forfeit' : 'victorious'}`;
  const skew = Date.parse(d.serverTime) - Date.now();
  const limit = d.stage?.type === 'round_robin' ? d.stage.config.maxDurationMinutes ?? 30 : 9999;
  const matchReactions = d.reactions.filter((r) => r.entity_type === 'match');
  const title = m.title || `${a?.display_name ?? 'TBD'} vs ${b?.display_name ?? 'TBD'}`;
  return (
    <>
      <section className="hero" style={{ minHeight: 'clamp(300px, 42vh, 500px)' }}>
        <div className="art" style={{ backgroundImage: `url(${coverArt})`, backgroundPosition: 'center' }} role="img" aria-label={featured?.alt_text ?? 'Match artwork'} />
        <div className="shell">
          <Crumbs items={[{ to: `/t/${d.tournament.slug}`, label: d.tournament.name }, { to: `/t/${d.tournament.slug}/fixtures`, label: d.stage?.name ?? 'Fixtures' }, { label: m.round_label ?? 'Match' }]} />
          <div className="kicker">
            <span>{d.stage?.name} · {m.round_label}</span>
            <StatusBadge m={m} />
            {m.best_of > 1 && <span className="badge">Best of {m.best_of}</span>}
          </div>
          <h1 style={{ fontSize: 'clamp(1.8rem, 4vw, 3.2rem)' }}>{title}</h1>
          {resultText && <div className="ui gold" style={{ fontSize: '1.2rem' }}>{resultText}</div>}
          {featured && (
            <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setCover(d.gallery.indexOf(featured))}>
              <Icon name="image" size={16} /> View cover screenshot
            </button>
          )}
        </div>
      </section>
      <div className="shell page stack">
        <section className="plate flush">
          <div className="versus big" style={{ ['--ca' as string]: a?.faction_colour ?? '#445', ['--cb' as string]: b?.faction_colour ?? '#544' }}>
            <SideBlock p={a} hero={heroName(m.hero_a)} won={done && m.winner === m.participant_a} term={term} />
            <div className="center">
              {done ? <div className="score">{scoreLine(m) === 'vs' ? '—' : scoreLine(m)}</div> : <div className="vs">VS</div>}
              {m.status === 'in_progress' && m.started_at && <MatchTimer startedAt={m.started_at} limit={limit} skew={skew} />}
              {!done && m.scheduled_at && m.status !== 'in_progress' && (
                <div style={{ marginTop: 8 }}>
                  <Countdown to={m.scheduled_at} />
                </div>
              )}
              {done && m.score_a != null && (
                <div className="small muted">
                  In-game score {m.score_a} – {m.score_b}
                </div>
              )}
            </div>
            <SideBlock p={b} hero={heroName(m.hero_b)} won={done && m.winner === m.participant_b} side="b" term={term} />
          </div>
          <div className="row" style={{ padding: '0 1.5rem 1.25rem', justifyContent: 'center' }}>
            {d.canEdit && m.participant_a && m.participant_b && !['cancelled', 'bye'].includes(m.status) && (
              <button className="btn primary lg" onClick={() => setReport(true)}>
                <Icon name="flag" /> {done ? 'Amend result' : 'Report result'}
              </button>
            )}
            {d.canEdit && !done && m.status !== 'in_progress' && m.participant_a && m.participant_b && (
              <button
                className="btn lg"
                onClick={async () => {
                  await api(`/api/matches/${m.id}/start`, { body: {} });
                  toast('Match started');
                  q.reload();
                }}
              >
                <Icon name="play" /> Start match
              </button>
            )}
            {d.canEdit && !done && (
              <button className="btn" onClick={() => setResched(true)}>
                <Icon name="calendar" /> {m.scheduled_at ? 'Reschedule' : 'Set time'}
              </button>
            )}
            {d.roomUrl && (
              <a className="btn" href={d.roomUrl} target="_blank" rel="noopener noreferrer">
                <Icon name="discord" /> {m.room}
              </a>
            )}
            {m.scheduled_at && (
              <a className="btn ghost" href={`/api/matches/${m.id}/ics`}>
                <Icon name="calendar" /> Add to calendar
              </a>
            )}
          </div>
          {m.status === 'needs_resolution' && (
            <div className="notice bad" style={{ margin: '0 1.5rem 1.25rem' }}>
              This knockout match ended in a draw. {d.stage?.config.drawResolution === 'rematch' ? 'Replay the game and report the new result.' : d.stage?.config.drawResolution === 'score' ? 'Report the in-game scores, or a moderator will decide.' : 'A moderator will decide who advances.'} Nobody advances until it's resolved.
            </div>
          )}
        </section>

        <div className="grid grid-main">
          <div className="stack">
            <section className="plate">
              <SectionTitle right={<span className="small muted">{d.gallery.length} image{d.gallery.length === 1 ? '' : 's'}</span>}>Battle gallery</SectionTitle>
              {d.gallery.length === 0 && <p className="muted">No screenshots yet{d.canEdit ? ' — add the first one below.' : '.'}</p>}
              <Gallery items={d.gallery} style={site?.theme.galleryStyle} onChanged={q.reload} canManage={(g) => d.canModerate || g.created_by === me?.user?.id || d.canEdit} />
              {d.canEdit && (
                <div style={{ marginTop: '1rem' }}>
                  <Uploader entityType="match" entityId={m.id} role="gallery" onDone={() => q.reload()} />
                </div>
              )}
            </section>
            <section className="plate">
              <SectionTitle>Battle notes</SectionTitle>
              <Notes d={d} onChanged={q.reload} />
            </section>
            <section className="plate">
              <SectionTitle as="h3">Files, replays and recordings</SectionTitle>
              {d.attachments.length === 0 && <p className="muted small">No files yet. Army lists, replays and recordings can be shared here — before or after the battle.</p>}
              <div className="stack-sm">
                {d.attachments.map((f) => (
                  <div key={f.attachment_id} className="row between" style={{ borderBottom: '1px solid var(--line-soft)', padding: '0.4rem 0' }}>
                    <span>
                      <a href={`${mediaUrl(f.id, 'original')}?download=1`}>
                        <Icon name="download" size={16} /> {f.original_filename}
                      </a>{' '}
                      <span className="small muted">
                        {f.category} · {bytes(f.size)} · {f.uploader} · <When iso={f.created_at} />
                      </span>
                    </span>
                    {(d.canModerate || f.created_by === me?.user?.id) && (
                      <button
                        className="icon-btn"
                        aria-label={`Remove ${f.original_filename}`}
                        onClick={async () => {
                          await del(`/api/attachments/${f.attachment_id}`);
                          q.reload();
                        }}
                      >
                        <Icon name="trash" />
                      </button>
                    )}
                  </div>
                ))}
                {d.attachments
                  .filter((g) => g.mime?.startsWith('video/'))
                  .map((v) => (
                    <video key={v.id} controls preload="none" src={mediaUrl(v.id, 'original')!} style={{ width: '100%' }} />
                  ))}
              </div>
              {d.canEdit && (
                <div style={{ marginTop: '0.75rem' }}>
                  <Uploader entityType="match" entityId={m.id} role="attachment" accept="*/*" label="Attach files" compact pasteTarget={false} onDone={() => q.reload()} />
                </div>
              )}
            </section>
          </div>
          <aside className="stack">
            <section className="plate">
              <SectionTitle as="h3">Report details</SectionTitle>
              <dl className="stack-sm" style={{ margin: 0 }}>
                <Detail k="Tournament" v={<Link to={`/t/${d.tournament.slug}`}>{d.tournament.name}</Link>} />
                <Detail k="Stage / round" v={`${d.stage?.name} · ${m.round_label}`} />
                <Detail k="Scheduled" v={m.scheduled_at ? `${fmtDate(m.scheduled_at, { weekday: 'long', day: 'numeric', month: 'long' })} ${fmtTime(m.scheduled_at)} ${tzAbbr()}${m.schedule_confirmed ? '' : ' (suggested)'}` : 'Not scheduled — play any time'} />
                {m.started_at && <Detail k="Started" v={fmtDateTime(m.started_at)} />}
                {m.completed_at && <Detail k="Completed" v={fmtDateTime(m.completed_at)} />}
                {m.duration_minutes != null && <Detail k="Duration" v={`${m.duration_minutes} min`} />}
                <Detail k={term.map ?? 'Map'} v={map?.name ?? '—'} />
                <Detail k="Game version" v={d.tournament.gameVersion ?? '—'} />
                <Detail k="Room" v={m.room ?? '—'} />
                {d.games.length > 0 && <Detail k="Games" v={d.games.map((g) => (g.winner === 'a' ? a?.display_name : b?.display_name)).join(', ')} />}
                {m.resolution_note && <Detail k="Resolution" v={m.resolution_note} />}
              </dl>
              <Reactions entityType="match" entityId={m.id} initial={matchReactions} />
            </section>
            {d.h2h.length > 0 && (
              <section className="plate">
                <SectionTitle as="h3">Previous meetings</SectionTitle>
                {d.h2h.map((h) => (
                  <Link key={h.id} to={`/matches/${h.id}`} className="row between small" style={{ padding: '0.3rem 0', color: 'var(--text)' }}>
                    <span>
                      {h.tournament} · {h.round_label}
                    </span>
                    <span className="gold">{h.winner_player === a?.player_id ? a?.display_name : h.winner_player === b?.player_id ? b?.display_name : 'Draw'}</span>
                  </Link>
                ))}
              </section>
            )}
            {d.canEdit && <MatchMeta d={d} onChanged={q.reload} />}
            {(d.canModerate || isRole('admin')) && (
              <section className="plate">
                <SectionTitle as="h3">Moderation</SectionTitle>
                <div className="stack-sm">
                  {m.status === 'in_progress' && (
                    <button
                      className="btn sm block"
                      onClick={async () => {
                        const v = prompt('Correct start time (HH:MM, today, your time zone)');
                        if (!v) return;
                        const [hh, mm] = v.split(':').map(Number);
                        const dt = new Date();
                        dt.setHours(hh, mm, 0, 0);
                        await api(`/api/matches/${m.id}/start`, { body: { startedAt: dt.toISOString() } });
                        q.reload();
                      }}
                    >
                      Correct start time
                    </button>
                  )}
                  {isRole('admin') && done && (
                    <button className="btn sm block" onClick={() => setConfirm('reset')}>
                      Reset result
                    </button>
                  )}
                  {!done && m.status !== 'cancelled' && (
                    <button className="btn sm block" onClick={() => setConfirm('cancel')}>
                      Cancel match
                    </button>
                  )}
                  {m.status === 'cancelled' && (
                    <button className="btn sm block" onClick={async () => { await api(`/api/matches/${m.id}/restore`, { body: {} }); q.reload(); }}>
                      Restore match
                    </button>
                  )}
                </div>
                {d.history.length > 0 && (
                  <details style={{ marginTop: '0.75rem' }}>
                    <summary className="small">Result history ({d.history.length})</summary>
                    <ul className="small">
                      {d.history.map((h, i) => (
                        <li key={i}>
                          {fmtDateTime(h.created_at)} · {h.who}: {JSON.parse(h.previous)?.outcome ?? 'none'} → {JSON.parse(h.next)?.outcome}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </section>
            )}
          </aside>
        </div>
      </div>
      {report && a && b && (
        <ReportResult
          m={{ id: m.id, version: m.version, best_of: m.best_of, aName: a.display_name, bName: b.display_name, mySide, isKnockout: d.stage?.type === 'bracket', heroes: d.heroes.filter((h) => h.status === 'active'), maps: d.maps.filter((x) => x.status === 'active'), aFaction: a.faction_id, bFaction: b.faction_id, terminology: term, showScore: d.game?.features?.score !== false, maxDuration: limit < 9999 ? limit : undefined }}
          onClose={() => setReport(false)}
          onDone={(w) => {
            setReport(false);
            w.forEach((x) => toast(x));
            q.reload();
          }}
        />
      )}
      {resched && <Reschedule m={m} canOverride={d.canModerate} onClose={() => setResched(false)} onDone={() => { setResched(false); q.reload(); }} />}
      {confirm === 'reset' && (
        <Confirm
          title="Reset this result?"
          danger
          confirmText="Reset result"
          body={<p>The result will be cleared{m.bracket_key ? ' and any later playoff matches that depended on it will be reset too' : ''}. A snapshot is saved first so this can be undone from Administration.</p>}
          onConfirm={async () => {
            await api(`/api/matches/${m.id}/reset`, { body: { cascade: true } });
            q.reload();
          }}
          onClose={() => setConfirm(null)}
        />
      )}
      {confirm === 'cancel' && (
        <Confirm title="Cancel this match?" body={<p>Reminders will stop and the players will be notified. You can restore it later.</p>} confirmText="Cancel match" danger onConfirm={async () => { await api(`/api/matches/${m.id}/cancel`, { body: {} }); q.reload(); }} onClose={() => setConfirm(null)} />
      )}
      {cover !== null && <Lightbox items={d.gallery} index={cover} onIndex={setCover} onClose={() => setCover(null)} />}
    </>
  );
}

function Detail({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="row between nowrap" style={{ alignItems: 'flex-start' }}>
      <dt className="ui small muted">{k}</dt>
      <dd style={{ margin: 0, textAlign: 'right' }}>{v}</dd>
    </div>
  );
}

function SideBlock({ p, hero, won, side = 'a', term }: { p: Participant | null; hero?: { name: string; portrait_media_id: string | null }; won: boolean; side?: 'a' | 'b'; term: Record<string, string> }) {
  return (
    <div className={`side ${side} ${won ? 'winner' : ''}`}>
      <Avatar mediaId={p?.avatar_media_id} name={p?.display_name} size={110} ring={p?.faction_colour} />
      <div style={{ minWidth: 0 }}>
        <div className="pname">{p ? <Link to={`/players/${p.player_id}`}>{p.display_name}</Link> : 'To be decided'}</div>
        {p && (
          <div className="meta">
            <Sigil preset={p.faction_preset} colour={p.faction_colour} mediaId={p.faction_icon_media_id} size={18} label={p.faction_name} />
            {p.faction_name}
          </div>
        )}
        {p?.army_name && <div className="small muted">{p.army_name}</div>}
        {hero && (
          <div className="small" style={{ marginTop: 4 }}>
            <span className="muted">{term.hero ?? 'Hero'}:</span> {hero.name}
          </div>
        )}
        {won && <span className="badge solid" style={{ marginTop: 6 }}>Victor</span>}
      </div>
    </div>
  );
}

function Notes({ d, onChanged }: { d: MatchData; onChanged: () => void }) {
  const { me } = useApp();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<'note' | 'comment'>(d.canEdit ? 'note' : 'comment');
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  return (
    <div className="stack">
      {d.notes.length === 0 && <p className="muted small">No notes yet. Players can share plans before the battle and stories after it.</p>}
      {d.notes.map((n) => (
        <article key={n.id} className="feed-item" style={{ borderLeftColor: n.kind === 'note' ? 'var(--primary)' : undefined }}>
          <Avatar mediaId={n.avatar} name={n.author} size={36} />
          <div style={{ minWidth: 0 }}>
            <div className="row between">
              <span>
                <strong>{n.author ?? 'Former player'}</strong> <span className="badge">{n.kind === 'note' ? 'Battle note' : 'Comment'}</span>
              </span>
              <span className="when">
                <When iso={n.created_at} />
                {n.updated_at !== n.created_at ? ' · edited' : ''}
              </span>
            </div>
            {editing === n.id ? (
              <div className="stack-sm" style={{ marginTop: 6 }}>
                <textarea value={editText} onChange={(e) => setEditText(e.target.value)} aria-label="Edit note" />
                <div className="row">
                  <button className="btn sm primary" onClick={async () => { await put(`/api/notes/${n.id}`, { body: editText }); setEditing(null); onChanged(); }}>
                    Save
                  </button>
                  <button className="btn sm ghost" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <Markdown text={n.body} />
            )}
            <div className="row">
              <Reactions entityType="note" entityId={n.id} initial={d.reactions.filter((r) => r.entity_type === 'note' && r.entity_id === n.id)} />
              {(n.author_id === me?.user?.id || d.canModerate) && editing !== n.id && (
                <>
                  {n.author_id === me?.user?.id && (
                    <button className="btn sm ghost" onClick={() => { setEditing(n.id); setEditText(n.body); }}>
                      Edit
                    </button>
                  )}
                  <button className="btn sm ghost" onClick={async () => { if (confirm('Remove this note?')) { await del(`/api/notes/${n.id}`); onChanged(); } }}>
                    Remove
                  </button>
                </>
              )}
            </div>
          </div>
        </article>
      ))}
      {me?.user && (
        <form
          className="stack-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!text.trim()) return;
            await api(`/api/matches/${d.match.id}/notes`, { body: { body: text, kind } });
            setText('');
            onChanged();
          }}
        >
          <label htmlFor="note">Add {kind === 'note' ? 'a battle note' : 'a comment'}</label>
          <textarea id="note" value={text} onChange={(e) => setText(e.target.value)} placeholder="Strategy, story, banter… **bold**, *italic*, links and YouTube URLs are supported." maxLength={8000} />
          <div className="row between">
            {d.canEdit ? (
              <div className="segmented" role="group" aria-label="Entry type">
                <button type="button" aria-pressed={kind === 'note'} onClick={() => setKind('note')}>
                  Battle note
                </button>
                <button type="button" aria-pressed={kind === 'comment'} onClick={() => setKind('comment')}>
                  Comment
                </button>
              </div>
            ) : (
              <span />
            )}
            <button className="btn primary" disabled={!text.trim()}>
              Post
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function MatchMeta({ d, onChanged }: { d: MatchData; onChanged: () => void }) {
  const m = d.match;
  const [f, setF] = useState({ title: m.title ?? '', mapId: m.map_id ?? '', heroA: m.hero_a ?? '', heroB: m.hero_b ?? '' });
  const { toast } = useApp();
  const t = d.game?.terminology ?? {};
  const locked = d.tournament.config.heroLock && !d.canModerate;
  return (
    <section className="plate">
      <SectionTitle as="h3">Match setup</SectionTitle>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await put(`/api/matches/${m.id}/meta`, { title: f.title || null, mapId: f.mapId || null, ...(locked ? {} : { heroA: f.heroA || null, heroB: f.heroB || null }) });
          toast('Saved');
          onChanged();
        }}
      >
        <div className="field">
          <label htmlFor="mt">Custom title</label>
          <input id="mt" type="text" maxLength={100} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. The Siege of Hill 7" />
        </div>
        {d.maps.length > 0 && (
          <div className="field">
            <label htmlFor="mm">{t.map ?? 'Map'}</label>
            <select id="mm" value={f.mapId} onChange={(e) => setF({ ...f, mapId: e.target.value })}>
              <option value="">—</option>
              {d.maps.filter((x) => x.status === 'active' || x.id === f.mapId).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {d.heroes.length > 0 &&
          (['a', 'b'] as const).map((s) => {
            const p = s === 'a' ? d.a : d.b;
            return (
              <div className="field" key={s}>
                <label htmlFor={`h${s}`}>
                  {p?.display_name}'s {t.hero ?? 'hero'}
                </label>
                <select id={`h${s}`} disabled={locked} value={s === 'a' ? f.heroA : f.heroB} onChange={(e) => setF({ ...f, [s === 'a' ? 'heroA' : 'heroB']: e.target.value })}>
                  <option value="">—</option>
                  {d.heroes
                    .filter((h) => (!h.faction_id || h.faction_id === p?.faction_id) && h.status === 'active')
                    .map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name}
                      </option>
                    ))}
                </select>
              </div>
            );
          })}
        <button className="btn sm primary">Save</button>
      </form>
    </section>
  );
}
