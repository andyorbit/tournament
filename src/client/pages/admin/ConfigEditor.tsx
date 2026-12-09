import { useState } from 'react';
import type { BracketStageConfig, LeagueStageConfig, StageConfig, Tiebreaker, TournamentConfig } from '../../../shared/engine/types';
import { DEFAULT_LEAGUE, DEFAULT_PLAYOFFS } from '../../../shared/defaults';
import { Icon } from '../../components/ui';

const TB_LABEL: Record<Tiebreaker, string> = {
  head_to_head: 'Head-to-head (mini-table among tied players)',
  wins: 'Total wins',
  score_diff: 'Score difference (needs reliable in-game scores)',
  admin_order: 'Administrator determination',
};

/** Ordered list with drag-and-drop plus accessible up/down buttons. */
export function OrderedList<T extends string>({ items, label, onChange, render }: { items: T[]; label: string; onChange: (v: T[]) => void; render: (t: T) => string }) {
  const [drag, setDrag] = useState<number | null>(null);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length) return;
    const n = [...items];
    const [x] = n.splice(from, 1);
    n.splice(to, 0, x);
    onChange(n);
  };
  return (
    <ol className="drag-list" aria-label={label} style={{ paddingLeft: 0, listStyle: 'none' }}>
      {items.map((t, i) => (
        <li
          key={t}
          className={`drag-item ${drag === i ? 'dragging' : ''}`}
          draggable
          onDragStart={() => setDrag(i)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => {
            if (drag !== null) move(drag, i);
            setDrag(null);
          }}
          onDragEnd={() => setDrag(null)}
        >
          <span className="handle" aria-hidden>
            ⋮⋮
          </span>
          <span className="num ui">{i + 1}.</span>
          <span className="grow">{render(t)}</span>
          <button type="button" className="btn sm ghost" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${render(t)} up`}>
            ▲
          </button>
          <button type="button" className="btn sm ghost" onClick={() => move(i, i + 1)} disabled={i === items.length - 1} aria-label={`Move ${render(t)} down`}>
            ▼
          </button>
          <button type="button" className="btn sm ghost" onClick={() => onChange(items.filter((x) => x !== t))} aria-label={`Remove ${render(t)}`}>
            <Icon name="close" size={14} />
          </button>
        </li>
      ))}
    </ol>
  );
}

const num = (v: string) => (v === '' ? 0 : Number(v));

export function ConfigEditor({ value, onChange, advanced }: { value: TournamentConfig; onChange: (c: TournamentConfig) => void; advanced: boolean }) {
  const set = (p: Partial<TournamentConfig>) => onChange({ ...value, ...p });
  const setStage = (i: number, p: Partial<StageConfig>) => set({ stages: value.stages.map((s, j) => (j === i ? ({ ...s, ...p } as StageConfig) : s)) });
  const hasLeague = value.stages.some((s) => s.type === 'round_robin');
  const hasBracket = value.stages.some((s) => s.type === 'bracket');
  return (
    <div className="stack">
      <fieldset>
        <legend>Stages</legend>
        <div className="row">
          <label className="check">
            <input
              type="checkbox"
              checked={hasLeague}
              onChange={(e) => set({ stages: e.target.checked ? [structuredClone(DEFAULT_LEAGUE), ...value.stages] : value.stages.filter((s) => s.type !== 'round_robin') })}
            />
            League (round robin)
          </label>
          <label className="check">
            <input type="checkbox" checked={hasBracket} onChange={(e) => set({ stages: e.target.checked ? [...value.stages, structuredClone(DEFAULT_PLAYOFFS)] : value.stages.filter((s) => s.type !== 'bracket') })} />
            Playoffs (knockout)
          </label>
        </div>
        <p className="tiny muted">Swiss, double elimination, persistent challenge ladders and multi-group stages are not implemented yet, so they are not offered here.</p>
      </fieldset>
      {value.stages.map((s, i) =>
        s.type === 'round_robin' ? (
          <LeagueEditor key={s.key} s={s} onChange={(p) => setStage(i, p)} advanced={advanced} />
        ) : (
          <BracketEditor key={s.key} s={s} onChange={(p) => setStage(i, p)} advanced={advanced} />
        ),
      )}
      <fieldset>
        <legend>Players & scheduling</legend>
        <div className="grid grid-3">
          <div className="field">
            <label htmlFor="cc">Simultaneous matches</label>
            <input id="cc" type="number" min={1} max={32} value={value.concurrency} onChange={(e) => set({ concurrency: num(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="mt">Match type</label>
            <select id="mt" value={value.teamSize > 1 ? '2v2' : '1v1'} onChange={(e) => set(e.target.value === '2v2' ? { matchType: '2v2', teamSize: 2 } : { matchType: '1v1', teamSize: 1 })}>
              <option value="1v1">1v1: players compete alone</option>
              <option value="2v2">2v2: players pick a partner and compete as a team</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="mp">{value.teamSize > 1 ? 'Maximum teams' : 'Maximum participants'}</label>
            <input id="mp" type="number" min={2} max={256} value={value.maxParticipants} onChange={(e) => set({ maxParticipants: num(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="br">Break between matches (min)</label>
            <input id="br" type="number" min={0} max={240} value={value.breakMinutes} onChange={(e) => set({ breakMinutes: num(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="ss">Preferred start</label>
            <input id="ss" type="time" value={value.schedule.start} onChange={(e) => set({ schedule: { ...value.schedule, start: e.target.value } })} />
          </div>
          <div className="field">
            <label htmlFor="se">Preferred end</label>
            <input id="se" type="time" value={value.schedule.end} onChange={(e) => set({ schedule: { ...value.schedule, end: e.target.value } })} />
          </div>
          <div className="field">
            <label htmlFor="tz">Time zone</label>
            <input id="tz" type="text" value={value.schedule.timezone} onChange={(e) => set({ schedule: { ...value.schedule, timezone: e.target.value } })} />
          </div>
        </div>
        <div className="row" role="group" aria-label="Playing days">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => (
            <label key={d} className="check">
              <input type="checkbox" checked={value.schedule.weekdays.includes(i)} onChange={(e) => set({ schedule: { ...value.schedule, weekdays: e.target.checked ? [...value.schedule.weekdays, i].sort() : value.schedule.weekdays.filter((x) => x !== i) } })} />
              {d}
            </label>
          ))}
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <label className="check">
            <input type="checkbox" checked={value.factionLock} onChange={(e) => set({ factionLock: e.target.checked })} />
            Lock factions for the whole tournament
          </label>
          <label className="check">
            <input type="checkbox" checked={value.heroLock} onChange={(e) => set({ heroLock: e.target.checked })} />
            Lock heroes/commanders
          </label>
        </div>
        <div className="row" style={{ marginTop: 8, alignItems: 'flex-end' }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="le">Late entry allowed until the league is … % played</label>
            <input id="le" type="number" min={0} max={100} value={(value.lateEntry ?? { untilPercent: 50 }).untilPercent} onChange={(e) => set({ lateEntry: { selfJoin: value.lateEntry?.selfJoin ?? false, untilPercent: num(e.target.value) } })} style={{ width: 90 }} />
          </div>
          <label className="check">
            <input type="checkbox" checked={value.lateEntry?.selfJoin ?? false} onChange={(e) => set({ lateEntry: { untilPercent: value.lateEntry?.untilPercent ?? 50, selfJoin: e.target.checked } })} />
            Members can join late themselves (otherwise an organiser adds them, or sends a tournament invitation)
          </label>
        </div>
      </fieldset>
      {advanced && (
        <fieldset>
          <legend>Written policies</legend>
          <p className="tiny muted">Shown to players on the Rules page. Disconnects, no-shows, withdrawals, game updates and anything else.</p>
          {Object.entries(value.policies).map(([k, v]) => (
            <div className="field" key={k}>
              <label htmlFor={`pol-${k}`}>{k.replace(/([A-Z])/g, ' $1')}</label>
              <textarea id={`pol-${k}`} value={v} onChange={(e) => set({ policies: { ...value.policies, [k]: e.target.value } })} style={{ minHeight: 60 }} />
            </div>
          ))}
          <button type="button" className="btn sm" onClick={() => { const k = prompt('Policy name (e.g. mapVeto)'); if (k) set({ policies: { ...value.policies, [k.replace(/\W/g, '')]: '' } }); }}>
            Add policy
          </button>
        </fieldset>
      )}
    </div>
  );
}

function LeagueEditor({ s, onChange, advanced }: { s: LeagueStageConfig; onChange: (p: Partial<LeagueStageConfig>) => void; advanced: boolean }) {
  const missing = (['head_to_head', 'wins', 'score_diff', 'admin_order'] as Tiebreaker[]).filter((t) => !s.tiebreakers.includes(t));
  return (
    <fieldset>
      <legend>{s.name}</legend>
      <div className="grid grid-3">
        <div className="field">
          <label htmlFor="ln">Stage name</label>
          <input id="ln" type="text" value={s.name} onChange={(e) => onChange({ name: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="lflat">Fixture order</label>
          <select id="lflat" value={s.flat ? 'open' : 'rounds'} onChange={(e) => onChange({ flat: e.target.value === 'open' })}>
            <option value="open">Open pool: play any fixture whenever both players are free</option>
            <option value="rounds">Rounds: fixtures grouped into rounds</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="enc">Times each pair meets</label>
          <select id="enc" value={s.encounters} onChange={(e) => onChange({ encounters: +e.target.value })}>
            <option value={1}>Once (single round robin)</option>
            <option value={2}>Twice (double round robin)</option>
            <option value={3}>Three times</option>
            <option value={4}>Four times</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="lbo">Match length</label>
          <select id="lbo" value={s.bestOf} onChange={(e) => onChange({ bestOf: +e.target.value })}>
            {[1, 3, 5].map((b) => (
              <option key={b} value={b}>
                Best of {b}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="pw">Points for a win</label>
          <input id="pw" type="number" value={s.scoring.win} onChange={(e) => onChange({ scoring: { ...s.scoring, win: num(e.target.value), forfeitWin: num(e.target.value) } })} />
        </div>
        <div className="field">
          <label htmlFor="pd">Points for a draw</label>
          <input id="pd" type="number" value={s.scoring.draw} onChange={(e) => onChange({ scoring: { ...s.scoring, draw: num(e.target.value) } })} />
        </div>
        <div className="field">
          <label htmlFor="pl">Points for a loss</label>
          <input id="pl" type="number" value={s.scoring.loss} onChange={(e) => onChange({ scoring: { ...s.scoring, loss: num(e.target.value) } })} />
        </div>
        {advanced && (
          <>
            <div className="field">
              <label htmlFor="fw">Forfeit win points</label>
              <input id="fw" type="number" value={s.scoring.forfeitWin} onChange={(e) => onChange({ scoring: { ...s.scoring, forfeitWin: num(e.target.value) } })} />
            </div>
            <div className="field">
              <label htmlFor="fl">Forfeit loss points</label>
              <input id="fl" type="number" value={s.scoring.forfeitLoss} onChange={(e) => onChange({ scoring: { ...s.scoring, forfeitLoss: num(e.target.value) } })} />
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor="md">Game time limit (minutes)</label>
          <input id="md" type="number" min={5} max={600} value={s.maxDurationMinutes} onChange={(e) => onChange({ maxDurationMinutes: num(e.target.value) })} />
        </div>
        <div className="field">
          <label htmlFor="qc">Players who qualify</label>
          <input id="qc" type="number" min={0} max={256} value={s.qualifyCount} onChange={(e) => onChange({ qualifyCount: num(e.target.value) })} />
        </div>
      </div>
      <label className="check">
        <input type="checkbox" checked={s.timeLimitIsDraw} onChange={(e) => onChange({ timeLimitIsDraw: e.target.checked })} />
        Reaching the time limit without a winner counts as a draw
      </label>
      <div style={{ marginTop: '1rem' }}>
        <label>Tiebreakers (after points, in order)</label>
        <OrderedList items={s.tiebreakers} label="Tiebreaker order" onChange={(t) => onChange({ tiebreakers: t })} render={(t) => TB_LABEL[t]} />
        {missing.length > 0 && (
          <div className="row" style={{ marginTop: 6 }}>
            {missing.map((t) => (
              <button key={t} type="button" className="btn sm" onClick={() => onChange({ tiebreakers: [...s.tiebreakers, t] })}>
                + {TB_LABEL[t]}
              </button>
            ))}
          </div>
        )}
        <p className="tiny muted">When a tiebreaker splits a group, any smaller group that's still tied is re-ranked from the first tiebreaker again (so head-to-head is recalculated among just those players). Ties that remain must be settled by administrator determination or a tiebreak match — never alphabetically.</p>
      </div>
    </fieldset>
  );
}

function BracketEditor({ s, onChange, advanced }: { s: BracketStageConfig; onChange: (p: Partial<BracketStageConfig>) => void; advanced: boolean }) {
  return (
    <fieldset>
      <legend>{s.name}</legend>
      <div className="grid grid-3">
        <div className="field">
          <label htmlFor="bf">Format</label>
          <select id="bf" value={s.format} onChange={(e) => onChange({ format: e.target.value as BracketStageConfig['format'], qualifiers: e.target.value === 'single_elimination' ? s.qualifiers : 6, semiPairing: e.target.value === 'wildcard_six' ? 'top_vs_wildcard' : s.semiPairing === 'top_vs_wildcard' ? 'reseed' : s.semiPairing })}>
            <option value="wildcard_six">6 players: 1v6, 2v5, 3v4 + wildcard</option>
            <option value="top_two_bye">6 players: top two get semi-final byes</option>
            <option value="single_elimination">Single elimination (any size)</option>
          </select>
        </div>
        {s.format === 'single_elimination' && (
          <div className="field">
            <label htmlFor="bq">Qualifiers</label>
            <input id="bq" type="number" min={2} max={64} value={s.qualifiers} onChange={(e) => onChange({ qualifiers: num(e.target.value) })} />
          </div>
        )}
        {(['bestOf', 'semiBestOf', 'finalBestOf'] as const).map((k) => (
          <div className="field" key={k}>
            <label htmlFor={k}>{{ bestOf: 'Early rounds', semiBestOf: 'Semi-finals', finalBestOf: 'Final' }[k]}</label>
            <select id={k} value={s[k]} onChange={(e) => onChange({ [k]: +e.target.value })}>
              {[1, 3, 5].map((b) => (
                <option key={b} value={b}>
                  Best of {b}
                </option>
              ))}
            </select>
          </div>
        ))}
        {s.format === 'wildcard_six' && (
          <div className="field">
            <label htmlFor="wc">Wildcard</label>
            <select id="wc" value={s.wildcardCriterion} onChange={(e) => onChange({ wildcardCriterion: e.target.value as BracketStageConfig['wildcardCriterion'] })}>
              <option value="best_ranked_loser">Highest league-ranked eliminated player</option>
              <option value="highest_score">Highest valid in-game score among losers</option>
              <option value="random">Random draw</option>
              <option value="admin">Chosen by an administrator</option>
            </select>
          </div>
        )}
        {s.format !== 'single_elimination' && (
          <div className="field">
            <label htmlFor="sp">Semi-final pairing</label>
            <select id="sp" value={s.semiPairing} onChange={(e) => onChange({ semiPairing: e.target.value as BracketStageConfig['semiPairing'] })}>
              {s.format === 'wildcard_six' && <option value="top_vs_wildcard">Top-ranked winner v wildcard</option>}
              <option value="reseed">Reseed all four by league rank (1v4, 2v3)</option>
              <option value="random">Random draw</option>
              <option value="manual">Set manually</option>
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="dr">If a knockout game is drawn</label>
          <select id="dr" value={s.drawResolution} onChange={(e) => onChange({ drawResolution: e.target.value as BracketStageConfig['drawResolution'] })}>
            <option value="rematch">Replay the game (rematch / overtime)</option>
            <option value="score">Higher valid in-game score wins</option>
            <option value="manual">A moderator decides</option>
          </select>
        </div>
      </div>
      <div className="row">
        {s.format !== 'single_elimination' && (
          <label className="check">
            <input type="checkbox" checked={s.avoidRematch} onChange={(e) => onChange({ avoidRematch: e.target.checked })} />
            Avoid repeat opponents in the semi-finals where possible
          </label>
        )}
        {advanced && (
          <label className="check">
            <input type="checkbox" checked={s.thirdPlace} onChange={(e) => onChange({ thirdPlace: e.target.checked })} />
            Third-place match
          </label>
        )}
      </div>
    </fieldset>
  );
}
