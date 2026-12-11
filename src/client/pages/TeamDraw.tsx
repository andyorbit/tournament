import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, mediaUrl, useApi } from '../lib/api';
import { useApp } from '../lib/app';
import { Crumbs, Empty, ErrorState, Loading } from '../components/ui';
import { useTournament } from './tournamentShared';

interface DrawCard {
  id: string;
  name: string;
  avatar: string | null;
  colour: string | null;
}
interface Draw {
  id: string;
  createdAt: string;
  revealAt: string;
  data: { players: DrawCard[]; teams: { name: string; a: string; b: string }[]; leftover: string[] };
}

// Timeline (ms from the reveal): shuffle, then each pair is dealt into its slot and flipped.
const SHUFFLE_MS = 3200;
const STEP_MS = 340;
const PAIR_MS = 1900;
const timelineEnd = (teams: number, leftover: number) => SHUFFLE_MS + (teams + leftover) * PAIR_MS + 1200;

function initials(name: string) {
  const parts = name.replace(/\(.*?\)/g, ' ').trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
}

/** Seeded pseudo-random, so every viewer sees the same shuffle. */
function rng(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

export default function TeamDraw() {
  const { slug } = useParams();
  const { data: d, error, loading, reload } = useTournament(slug);
  const { isRole, toast } = useApp();
  const staff = isRole('moderator');
  // Poll so everyone watching sees a new draw the moment the organiser starts it.
  const q = useApi<{ draw: Draw | null; serverTime: string }>(d ? `/api/tournaments/${d.tournament.id}/draw` : null, { poll: 2500 });
  const [skew, setSkew] = useState(0);
  useEffect(() => {
    if (q.data) setSkew(Date.parse(q.data.serverTime) - Date.now());
  }, [q.data]);
  const draw = q.data?.draw ?? null;
  const [replayFrom, setReplayFrom] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setReplayFrom(null), [draw?.id]);

  if (loading || (d && q.loading && !q.data)) return <Loading />;
  if (error || !d) return <ErrorState error={error} retry={reload} />;
  const teamEvent = d.tournament.config.teamSize > 1;
  const played = d.matches.some((m) => m.status === 'completed' || m.status === 'in_progress');

  const start = async () => {
    if (!window.confirm(draw ? 'Re-draw all teams? Every team is broken up and paired again at random, and the fixtures are rebuilt. Everyone watching this page sees the new draw.' : 'Start the team draw? Everyone watching this page sees it live.')) return;
    setBusy(true);
    try {
      const r = await api<{ fixturesProblem: string | null }>(`/api/tournaments/${d.tournament.id}/draw`, { body: {} });
      if (r.fixturesProblem) toast(r.fixturesProblem, 'error');
      await q.reload();
      reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="shell stack">
      <Crumbs items={[{ to: `/t/${d.tournament.slug}`, label: d.tournament.name }, { label: 'Team draw' }]} />
      <div className="row between">
        <div>
          <div className="draw-kicker">2v2 · The draw</div>
          <h1 style={{ margin: 0 }}>Who fights beside whom?</h1>
        </div>
        <div className="row">
          {draw && (
            <button className="btn" onClick={() => setReplayFrom(Date.now())}>
              ↻ Replay
            </button>
          )}
          {staff && teamEvent && (
            <button className="btn primary" disabled={busy || played} title={played ? 'Matches have been played; teams can no longer be re-drawn' : undefined} onClick={start}>
              {busy ? 'Drawing…' : draw ? 'Re-draw teams' : 'Start the draw'}
            </button>
          )}
        </div>
      </div>
      {!teamEvent ? (
        <Empty title="Not a team event">Team draws are for 2v2 tournaments.</Empty>
      ) : !draw ? (
        <Empty title="No draw yet">{staff ? 'Press “Start the draw”. Share this page first — everyone who has it open will watch the teams being drawn live.' : 'The organiser hasn’t drawn the teams yet. Keep this page open — the draw will play here live.'}</Empty>
      ) : (
        <DrawStage key={`${draw.id}-${replayFrom ?? 0}`} draw={draw} startAt={replayFrom ?? Date.parse(draw.revealAt) - skew} />
      )}
    </div>
  );
}

function DrawStage({ draw, startAt }: { draw: Draw; startAt: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(1000);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const { players, teams, leftover } = draw.data;
  const end = timelineEnd(teams.length, leftover.length);
  // Old draws open on the result; recent ones (or a replay) play from where the timeline is now.
  const [now, setNow] = useState(() => Date.now());
  const elapsed = now - startAt;
  const finished = elapsed > end;
  useEffect(() => {
    if (finished) return;
    const t = setInterval(() => setNow(Date.now()), 60);
    return () => clearInterval(t);
  }, [finished]);

  const small = w < 640;
  const CW = small ? 78 : 118;
  const CH = small ? 104 : 156;
  const GAP = small ? 8 : 14;
  const slotW = CW * 2 + GAP + 24;
  const slotH = CH + (small ? 62 : 74);
  const cols = Math.max(1, Math.floor((w + 18) / (slotW + 18)));
  const deckH = CH + 70;
  const slots = teams.length + (leftover.length ? 1 : 0);
  const rows = Math.ceil(slots / cols);
  const height = deckH + rows * (slotH + 18) + 10;
  const rowW = (i: number) => {
    const inRow = Math.min(cols, slots - Math.floor(i / cols) * cols);
    return inRow * slotW + (inRow - 1) * 18;
  };
  const slotPos = (i: number) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    return { x: (w - rowW(i)) / 2 + col * (slotW + 18), y: deckH + row * (slotH + 18) };
  };
  const deck = { x: w / 2 - CW / 2, y: 22 };

  // Where each card is in the deal order.
  const order = useMemo(() => {
    const m = new Map<string, { slot: number; side: 0 | 1 }>();
    teams.forEach((t, i) => {
      m.set(t.a, { slot: i, side: 0 });
      m.set(t.b, { slot: i, side: 1 });
    });
    leftover.forEach((id) => m.set(id, { slot: teams.length, side: 0 }));
    return m;
  }, [teams, leftover]);
  const rand = useMemo(() => rng(draw.id), [draw.id]);
  const jitter = useMemo(() => players.map(() => Array.from({ length: 12 }, () => [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1])), [players, rand]);

  const beforeReveal = elapsed < 0;
  const shuffleStep = Math.floor(Math.max(0, elapsed) / STEP_MS);
  const dealt = (slot: number) => elapsed - SHUFFLE_MS - slot * PAIR_MS;

  return (
    <div ref={box} className="draw-stage" style={{ height }}>
      {beforeReveal && (
        <div className="draw-countdown">
          The draw begins in <b>{Math.ceil(-elapsed / 1000)}</b>
        </div>
      )}
      {/* team slots */}
      {Array.from({ length: slots }, (_, i) => {
        const p = slotPos(i);
        const isLeft = i === teams.length;
        const shown = dealt(i) > 1150;
        return (
          <div key={i} className={`draw-slot ${shown ? 'revealed' : ''} ${isLeft ? 'leftover' : ''}`} style={{ left: p.x, top: p.y, width: slotW, height: slotH }}>
            <div className="draw-slot-name" style={{ top: CH + 22 }}>
              {isLeft ? 'Waiting for a partner' : teams[i].name}
            </div>
            {!isLeft && <div className="draw-slot-no">Team {i + 1}</div>}
          </div>
        );
      })}
      {/* cards */}
      {players.map((pl, idx) => {
        const o = order.get(pl.id)!;
        const t = dealt(o.slot) - o.side * 380; // partner follows a beat later
        const sp = slotPos(o.slot);
        let x = deck.x;
        let y = deck.y;
        let rot = 0;
        let flip = false;
        let z = 10 + idx;
        let dur = 0.32;
        if (!beforeReveal && elapsed < SHUFFLE_MS) {
          // riffle: cards spring out of the deck and back in, in a seeded pattern
          const j = jitter[idx][shuffleStep % 12];
          const out = shuffleStep % 2 === 0;
          x = deck.x + (out ? j[0] * (small ? 110 : 230) : j[0] * 8);
          y = deck.y + (out ? j[1] * 26 : j[1] * 4);
          rot = out ? j[2] * 22 : j[2] * 4;
          z = 10 + ((idx * 7 + shuffleStep * 3) % players.length);
          dur = 0.28;
        } else if (t >= 0) {
          x = sp.x + 12 + o.side * (CW + GAP);
          y = sp.y + 12;
          rot = 0;
          flip = t > 650;
          z = 100 + o.slot * 2 + o.side;
          dur = 0.7;
        } else if (!beforeReveal) {
          // waiting in the deck, slightly fanned
          x = deck.x + ((idx % 5) - 2) * 1.5;
          y = deck.y + (idx % 3);
          rot = ((idx % 7) - 3) * 1.2;
        }
        const hot = t >= 0 && t < 1400;
        return (
          <div
            key={pl.id}
            className={`draw-card ${flip ? 'flipped' : ''} ${hot ? 'hot' : ''}`}
            style={{ width: CW, height: CH, transform: `translate(${x}px, ${y}px) rotate(${rot}deg)`, zIndex: z, transitionDuration: `${dur}s` }}
          >
            <div className="draw-card-inner">
              <div className="draw-face draw-back">
                <span>✠</span>
              </div>
              <div className="draw-face draw-front" style={{ borderColor: pl.colour ?? undefined }}>
                {pl.avatar ? <img src={mediaUrl(pl.avatar, 'medium')!} alt="" /> : <div className="draw-initials" style={{ background: pl.colour ?? '#3a3f46' }}>{initials(pl.name)}</div>}
                <div className="draw-name">{pl.name}</div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
