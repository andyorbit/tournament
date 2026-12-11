import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { api, mediaUrl, useApi } from '../lib/api';
import { useApp } from '../lib/app';
import { artUrl } from '../lib/theme';
import { fmtDate, fmtTime, tzAbbr } from '../lib/format';
import { Avatar, Countdown, Empty, ErrorState, FormGuide, Icon, Loading, SectionTitle, Sigil, StatusBadge } from '../components/ui';
import { ReportResult, Reschedule } from '../components/matchActions';
import { Uploader } from '../components/media';
import { ActivityFeed } from './Community';

interface DashMatch {
  id: string;
  tournament_id: string;
  tournament_name: string;
  tournament_slug: string;
  round_label: string | null;
  status: 'pending' | 'scheduled' | 'in_progress' | 'needs_resolution';
  scheduled_at: string | null;
  schedule_confirmed: number;
  room: string | null;
  roomUrl: string | null;
  version: number;
  best_of: number;
  bracket_key: string | null;
  mySide: 'a' | 'b';
  a_name: string;
  b_name: string;
  a_avatar: string | null;
  b_avatar: string | null;
  a_player: string;
  b_player: string;
  a_faction: string | null;
  b_faction: string | null;
  a_preset: string | null;
  b_preset: string | null;
  a_colour: string | null;
  b_colour: string | null;
  opponentReady: boolean;
  iAmReady: boolean;
}

interface Dash {
  next: DashMatch | null;
  outstanding: DashMatch[];
  tournaments: { id: string; slug: string; name: string; position: number | null; of: number | null; points: number | null; form: ('W' | 'D' | 'L')[]; qualifies: boolean | null; progress: { done: number; all: number } }[];
  activity: never[];
  unread: number;
  invites: { id: string; slug: string; name: string; game: string }[];
  screenshots: { id: string; match_id: string; alt_text: string | null; variants: Record<string, unknown> }[];
}

export default function Dashboard() {
  const { me, site } = useApp();
  const [params] = useSearchParams();
  const q = useApi<Dash>(me?.user ? '/api/me/dashboard' : null, { poll: 30000 });
  if (!me?.user) return <Navigate to="/login?next=/dashboard" replace />;
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  const d = q.data;
  return (
    <div className="shell page stack">
      <div className="row between">
        <div>
          <div className="ui small gold">My dashboard</div>
          <h1 style={{ margin: 0, fontSize: '2rem' }}>Welcome back, {me.user.displayName}</h1>
        </div>
        {d.unread > 0 && (
          <Link to="/notifications" className="btn">
            <Icon name="bell" /> {d.unread} new
          </Link>
        )}
      </div>
      {params.get('problem') && <div className="notice bad" role="alert">{params.get('problem')}</div>}
      {params.get('joined') && <div className="notice" role="status">You're entered in {params.get('joined')}. It appears here once the organiser opens it.</div>}
      {d.invites.map((i) => (
        <div key={i.id} className="notice row between">
          <span>
            You're invited to <strong>{i.name}</strong> ({i.game}).
          </span>
          <Link className="btn sm primary" to={`/t/${i.slug}`}>
            Accept or decline
          </Link>
        </div>
      ))}
      {d.next ? <NextMatch m={d.next} onChanged={q.reload} heroArt={artUrl(site?.theme.heroArt)} /> : <Empty title="No matches waiting for you" icon="swords">Nothing to play right now. <Link to="/tournaments">Browse tournaments</Link></Empty>}
      <div className="grid grid-main">
        <div className="stack">
          {d.outstanding.length > 1 && (
            <section className="plate">
              <SectionTitle as="h3">Your remaining fixtures</SectionTitle>
              <div className="mlist">
                {d.outstanding.slice(1).map((m) => (
                  <Outstanding key={m.id} m={m} onChanged={q.reload} />
                ))}
              </div>
            </section>
          )}
          <section className="plate">
            <SectionTitle as="h3">Recent activity</SectionTitle>
            <DashFeed />
          </section>
        </div>
        <aside className="stack">
          {d.tournaments.map((t) => (
            <Link key={t.id} to={`/t/${t.slug}/standings`} className="plate" style={{ display: 'block', color: 'var(--text)', textDecoration: 'none' }}>
              <div className="ui small muted">{t.name}</div>
              <div className="row between" style={{ marginTop: 6 }}>
                <div className="kpi">
                  <b className="gold">{t.position ? `#${t.position}` : '—'}</b>
                  <span>of {t.of ?? '—'} in the league</span>
                </div>
                <div className="kpi" style={{ textAlign: 'right' }}>
                  <b>{t.points ?? 0}</b>
                  <span>points</span>
                </div>
              </div>
              <div className="row between" style={{ marginTop: 8 }}>
                <FormGuide form={t.form} />
                {t.qualifies !== null && <span className={`badge ${t.qualifies ? 'ok' : ''}`}>{t.qualifies ? 'Qualifying' : 'Outside the cut'}</span>}
              </div>
              <div className="progress" style={{ marginTop: 10 }} aria-label="Tournament progress">
                <span style={{ width: `${t.progress?.all ? (t.progress.done / t.progress.all) * 100 : 0}%` }} />
              </div>
            </Link>
          ))}
          <section className="plate">
            <SectionTitle as="h3">Quick links</SectionTitle>
            <div className="stack-sm">
              <Link className="btn block" to="/profile#availability">
                <Icon name="calendar" /> Set my availability
              </Link>
              <Link className="btn block" to="/notifications#preferences">
                <Icon name="bell" /> Notification settings
              </Link>
              <Link className="btn block" to="/profile">
                <Icon name="edit" /> Edit my profile
              </Link>
            </div>
          </section>
          {d.screenshots.length > 0 && (
            <section className="plate">
              <SectionTitle as="h3">Latest screenshots</SectionTitle>
              <div className="feed-thumbs" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
                {d.screenshots.map((s) => (
                  <Link key={s.id} to={`/matches/${s.match_id}`}>
                    <img src={mediaUrl(s.id, 'thumb')!} alt={s.alt_text ?? 'Screenshot'} loading="lazy" />
                  </Link>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

function NextMatch({ m, onChanged, heroArt }: { m: DashMatch; onChanged: () => void; heroArt: string }) {
  const [report, setReport] = useState(false);
  const [resched, setResched] = useState(false);
  const [upload, setUpload] = useState(false);
  const { toast } = useApp();
  const me = m.mySide === 'a' ? { name: m.a_name, avatar: m.a_avatar, faction: m.a_faction, preset: m.a_preset, colour: m.a_colour } : { name: m.b_name, avatar: m.b_avatar, faction: m.b_faction, preset: m.b_preset, colour: m.b_colour };
  const opp = m.mySide === 'a' ? { id: m.b_player, name: m.b_name, avatar: m.b_avatar, faction: m.b_faction, preset: m.b_preset, colour: m.b_colour } : { id: m.a_player, name: m.a_name, avatar: m.a_avatar, faction: m.a_faction, preset: m.a_preset, colour: m.a_colour };
  const ready = async (v: boolean) => {
    await api(`/api/matches/${m.id}/ready`, { body: { ready: v } });
    toast(v ? 'Marked ready — your opponent has been told' : 'No longer marked ready');
    onChanged();
  };
  const start = async () => {
    await api(`/api/matches/${m.id}/start`, { body: {} });
    toast('Match started — timer running');
    onChanged();
  };
  return (
    <section className="plate next-match" aria-label="Your next match">
      <div className="bgart" style={{ backgroundImage: `url(${heroArt})` }} />
      <div style={{ padding: '1.25rem 1.5rem 0' }} className="row between">
        <span className="ui gold">{m.status === 'in_progress' ? 'Your battle is underway' : 'Your next battle'}</span>
        <span className="row small muted">
          <StatusBadge m={m} />
          <Link to={`/t/${m.tournament_slug}`}>{m.tournament_name}</Link> · {m.round_label}
        </span>
      </div>
      <div className="versus big" style={{ ['--ca' as string]: me.colour ?? '#445', ['--cb' as string]: opp.colour ?? '#544' }}>
        <div className="side a">
          <Avatar mediaId={me.avatar} name={me.name} size={88} ring={me.colour} />
          <div>
            <div className="pname">You</div>
            <div className="meta">
              <Sigil preset={me.preset} colour={me.colour} size={16} /> {me.faction ?? 'No faction chosen'}
            </div>
          </div>
        </div>
        <div className="center">
          <div className="vs">VS</div>
          {m.scheduled_at && m.status !== 'in_progress' ? (
            <div style={{ marginTop: 8 }}>
              <Countdown to={m.scheduled_at} />
              <div className="small muted" style={{ marginTop: 4 }}>
                {fmtDate(m.scheduled_at, { weekday: 'long', day: 'numeric', month: 'long' })} · {fmtTime(m.scheduled_at)} {tzAbbr()}
              </div>
            </div>
          ) : m.status !== 'in_progress' ? (
            <div className="small muted">No time set — play whenever you're both free</div>
          ) : null}
        </div>
        <div className="side b">
          <Avatar mediaId={opp.avatar} name={opp.name} size={88} ring={opp.colour} />
          <div>
            <div className="pname">
              <Link to={`/players/${opp.id}`}>{opp.name}</Link>
            </div>
            <div className="meta">
              {opp.faction} <Sigil preset={opp.preset} colour={opp.colour} size={16} />
            </div>
            {m.opponentReady && <span className="badge ok">Ready</span>}
          </div>
        </div>
      </div>
      <div style={{ padding: '0 1.5rem 1.5rem' }} className="stack-sm">
        <div className="actions">
          <button className="btn primary lg" onClick={() => setReport(true)}>
            <Icon name="flag" /> Report result
          </button>
          {m.status !== 'in_progress' &&
            (m.iAmReady ? (
              <button className="btn lg" onClick={() => ready(false)} aria-pressed="true">
                <Icon name="check" /> Ready
              </button>
            ) : (
              <button className="btn lg" onClick={() => ready(true)}>
                I'm ready
              </button>
            ))}
          {m.status !== 'in_progress' && (
            <button className="btn lg" onClick={start}>
              <Icon name="play" /> Start match
            </button>
          )}
          {m.roomUrl && (
            <a className="btn lg" href={m.roomUrl} target="_blank" rel="noopener noreferrer">
              <Icon name="discord" /> Join {m.room ?? 'Discord'}
            </a>
          )}
          <button className="btn" onClick={() => setResched(true)}>
            <Icon name="calendar" /> {m.scheduled_at ? 'Reschedule' : 'Set a time'}
          </button>
          <button className="btn" onClick={() => setUpload((u) => !u)} aria-expanded={upload}>
            <Icon name="image" /> Screenshots
          </button>
          <Link className="btn ghost" to={`/matches/${m.id}`}>
            Match page →
          </Link>
        </div>
        {!m.roomUrl && m.room && <div className="small muted">Room: {m.room}</div>}
        {upload && <Uploader entityType="match" entityId={m.id} role="gallery" onDone={() => toast('Screenshots added to the battle report')} />}
      </div>
      {report && (
        <ReportResult
          m={{ id: m.id, version: m.version, best_of: m.best_of, aName: m.a_name, bName: m.b_name, mySide: m.mySide, isKnockout: !!m.bracket_key }}
          onClose={() => setReport(false)}
          onDone={(w) => {
            setReport(false);
            w.forEach((x) => toast(x));
            onChanged();
          }}
        />
      )}
      {resched && <Reschedule m={m} onClose={() => setResched(false)} onDone={() => { setResched(false); onChanged(); }} />}
    </section>
  );
}

function Outstanding({ m, onChanged }: { m: DashMatch; onChanged: () => void }) {
  const [report, setReport] = useState(false);
  const opp = m.mySide === 'a' ? { name: m.b_name, avatar: m.b_avatar, preset: m.b_preset, colour: m.b_colour } : { name: m.a_name, avatar: m.a_avatar, preset: m.a_preset, colour: m.a_colour };
  return (
    <div className="row between" style={{ padding: '0.5rem 0', borderBottom: '1px solid var(--line-soft)' }}>
      <Link to={`/matches/${m.id}`} className="who" style={{ color: 'var(--text)' }}>
        <Avatar mediaId={opp.avatar} name={opp.name} size={34} ring={opp.colour} />
        <span>
          <span className="name">vs {opp.name}</span> <Sigil preset={opp.preset} colour={opp.colour} size={14} />
          <span className="small muted" style={{ display: 'block' }}>
            {m.tournament_name} · {m.round_label} · {m.scheduled_at ? `${fmtDate(m.scheduled_at)} ${fmtTime(m.scheduled_at)}` : 'unscheduled'}
          </span>
        </span>
      </Link>
      <button className="btn sm" onClick={() => setReport(true)}>
        Report
      </button>
      {report && <ReportResult m={{ id: m.id, version: m.version, best_of: m.best_of, aName: m.a_name, bName: m.b_name, mySide: m.mySide, isKnockout: !!m.bracket_key }} onClose={() => setReport(false)} onDone={() => { setReport(false); onChanged(); }} />}
    </div>
  );
}

function DashFeed() {
  const f = useApi<{ activity: never[] }>('/api/activity');
  if (!f.data) return <Loading />;
  return <ActivityFeed items={f.data.activity.slice(0, 10)} compact />;
}
