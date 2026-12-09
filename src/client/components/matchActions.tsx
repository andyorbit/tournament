import { useState } from 'react';
import { api, ApiError, idemKey } from '../lib/api';
import { fmtDateTime, fromLocalInput, toLocalInput, tzAbbr } from '../lib/format';
import { useApp } from '../lib/app';
import { Modal } from './ui';
import { postResultCard } from './ResultCardPoster';

export interface ReportTarget {
  id: string;
  version: number;
  best_of: number;
  aName: string;
  bName: string;
  mySide?: 'a' | 'b' | null;
  isKnockout?: boolean;
  heroes?: { id: string; name: string; faction_id: string | null }[];
  maps?: { id: string; name: string }[];
  aFaction?: string | null;
  bFaction?: string | null;
  showScore?: boolean;
  terminology?: Record<string, string>;
  maxDuration?: number;
}

/** The two-click result form. "I won" / "My opponent won" first; everything else is optional. */
export function ReportResult({ m, onClose, onDone }: { m: ReportTarget; onClose: () => void; onDone: (warnings: string[]) => void }) {
  const { toast } = useApp();
  const [key] = useState(idemKey);
  const [more, setMore] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [gamesA, setGamesA] = useState<number | ''>('');
  const [gamesB, setGamesB] = useState<number | ''>('');
  const [extra, setExtra] = useState({ durationMinutes: '', mapId: '', heroA: '', heroB: '', scoreA: '', scoreB: '' });
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<{ outcome: string | null; version: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const side = m.mySide;
  const t = m.terminology ?? {};
  const choices: { value: string; label: string }[] = side
    ? [
        { value: side === 'a' ? 'a_win' : 'b_win', label: 'I won' },
        { value: side === 'a' ? 'b_win' : 'a_win', label: 'My opponent won' },
      ]
    : [
        { value: 'a_win', label: `${m.aName} won` },
        { value: 'b_win', label: `${m.bName} won` },
      ];
  const submit = async (o: string, force = false, version = m.version) => {
    setBusy(true);
    setErr(null);
    try {
      const num = (s: string) => (s === '' ? null : Number(s));
      const r = await api<{ warnings: string[] }>(`/api/matches/${m.id}/result`, {
        body: {
          outcome: o,
          expectedVersion: version,
          idempotencyKey: key,
          force,
          gamesA: m.best_of > 1 && gamesA !== '' ? gamesA : null,
          gamesB: m.best_of > 1 && gamesB !== '' ? gamesB : null,
          durationMinutes: num(extra.durationMinutes),
          mapId: extra.mapId || null,
          heroA: extra.heroA || null,
          heroB: extra.heroB || null,
          scoreA: num(extra.scoreA),
          scoreB: num(extra.scoreB),
        },
      });
      toast('Result saved — standings updated');
      postResultCard({ matchId: m.id });
      onDone(r.warnings ?? []);
    } catch (e) {
      const ae = e as ApiError;
      if (ae.code === 'stale') setConflict((ae.details as { current: { outcome: string | null; version: number } })?.current ?? null);
      else setErr(ae.message);
    } finally {
      setBusy(false);
    }
  };
  const opts = (list: { id: string; name: string; faction_id?: string | null }[] | undefined, faction?: string | null) => (list ?? []).filter((h) => !faction || !h.faction_id || h.faction_id === faction);
  return (
    <Modal title="Report result" onClose={onClose}>
      <div className="stack">
        <div className="ui muted small">
          {m.aName} vs {m.bName}
          {m.best_of > 1 ? ` · Best of ${m.best_of}` : ''}
        </div>
        {conflict ? (
          <div className="notice warn">
            <p>
              <strong>This match was updated while you had the form open.</strong> The current recorded result is: <strong>{conflict.outcome ? conflict.outcome.replace(/_/g, ' ') : 'no result'}</strong>.
            </p>
            <div className="row">
              <button className="btn" onClick={onClose}>
                Keep current result
              </button>
              <button className="btn primary" disabled={busy} onClick={() => outcome && submit(outcome, true, conflict.version)}>
                Overwrite with mine
              </button>
            </div>
          </div>
        ) : (
          <>
            {m.best_of > 1 && (
              <fieldset>
                <legend>Games won</legend>
                <div className="row">
                  <label className="grow">
                    {m.aName}
                    <input type="number" min={0} max={9} value={gamesA} onChange={(e) => setGamesA(e.target.value === '' ? '' : +e.target.value)} />
                  </label>
                  <label className="grow">
                    {m.bName}
                    <input type="number" min={0} max={9} value={gamesB} onChange={(e) => setGamesB(e.target.value === '' ? '' : +e.target.value)} />
                  </label>
                </div>
              </fieldset>
            )}
            <div className="grid grid-2">
              {choices.map((c) => (
                <button key={c.value} className={`btn lg ${outcome === c.value ? 'primary' : ''}`} disabled={busy} onClick={() => (more ? setOutcome(c.value) : submit(c.value))}>
                  {c.label}
                </button>
              ))}
            </div>
            <div className="row">
              {[
                { v: 'draw', l: m.isKnockout ? 'Draw (needs resolving)' : `Draw${m.maxDuration ? ` / ${m.maxDuration}-min limit` : ''}` },
                { v: side === 'b' ? 'b_forfeit_win' : 'a_forfeit_win', l: side ? 'Opponent forfeited' : `${m.aName} by forfeit` },
                { v: side === 'b' ? 'a_forfeit_win' : 'b_forfeit_win', l: side ? 'I forfeited' : `${m.bName} by forfeit` },
                { v: 'abandoned', l: 'Abandoned / technical issue' },
              ].map((c) => (
                <button key={c.v} className={`btn sm ${outcome === c.v ? 'primary' : ''}`} disabled={busy} onClick={() => (more ? setOutcome(c.v) : submit(c.v))}>
                  {c.l}
                </button>
              ))}
            </div>
            <button className="btn ghost sm" onClick={() => setMore((x) => !x)} aria-expanded={more}>
              {more ? 'Hide details' : 'Add details (map, commanders, duration…)'}
            </button>
            {more && (
              <div className="stack-sm">
                <div className="grid grid-2">
                  <div className="field">
                    <label htmlFor="dur">Duration (minutes)</label>
                    <input id="dur" type="number" min={0} max={1440} value={extra.durationMinutes} onChange={(e) => setExtra({ ...extra, durationMinutes: e.target.value })} />
                  </div>
                  {!!m.maps?.length && (
                    <div className="field">
                      <label htmlFor="map">{t.map ?? 'Map'}</label>
                      <select id="map" value={extra.mapId} onChange={(e) => setExtra({ ...extra, mapId: e.target.value })}>
                        <option value="">—</option>
                        {m.maps.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {!!m.heroes?.length && (
                    <>
                      <div className="field">
                        <label htmlFor="ha">{`${m.aName}'s ${t.hero ?? 'hero'}`}</label>
                        <select id="ha" value={extra.heroA} onChange={(e) => setExtra({ ...extra, heroA: e.target.value })}>
                          <option value="">—</option>
                          {opts(m.heroes, m.aFaction).map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="hb">{`${m.bName}'s ${t.hero ?? 'hero'}`}</label>
                        <select id="hb" value={extra.heroB} onChange={(e) => setExtra({ ...extra, heroB: e.target.value })}>
                          <option value="">—</option>
                          {opts(m.heroes, m.bFaction).map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </>
                  )}
                  {m.showScore !== false && (
                    <>
                      <div className="field">
                        <label htmlFor="sa">{m.aName} in-game score</label>
                        <input id="sa" type="number" value={extra.scoreA} onChange={(e) => setExtra({ ...extra, scoreA: e.target.value })} />
                      </div>
                      <div className="field">
                        <label htmlFor="sb">{m.bName} in-game score</label>
                        <input id="sb" type="number" value={extra.scoreB} onChange={(e) => setExtra({ ...extra, scoreB: e.target.value })} />
                      </div>
                    </>
                  )}
                </div>
                <button className="btn primary block" disabled={!outcome || busy} onClick={() => outcome && submit(outcome)}>
                  Save result
                </button>
              </div>
            )}
            {err && <div className="notice bad" role="alert">{err}</div>}
            <p className="tiny muted">Results are saved immediately — no confirmation from your opponent is needed. You can add screenshots and notes afterwards.</p>
          </>
        )}
      </div>
    </Modal>
  );
}

export function Reschedule({ m, onClose, onDone, canOverride }: { m: { id: string; scheduled_at: string | null; room: string | null }; onClose: () => void; onDone: () => void; canOverride?: boolean }) {
  const [at, setAt] = useState(toLocalInput(m.scheduled_at));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ msg: string; canOverride?: boolean } | null>(null);
  const { toast } = useApp();
  const save = async (override = false, clear = false) => {
    setBusy(true);
    try {
      await api(`/api/matches/${m.id}/schedule`, { body: { at: clear ? null : fromLocalInput(at), confirmed: true, override } });
      toast(clear ? 'Time cleared' : 'Match time saved — your opponent will be notified');
      onDone();
    } catch (e) {
      const ae = e as ApiError;
      setErr({ msg: ae.message, canOverride: (ae.details as { canOverride?: boolean })?.canOverride });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Set match time" onClose={onClose}>
      <div className="stack">
        <p className="small muted">Agree a time with your opponent (e.g. on Discord), then set it here. Matches can be played early whenever you're both free. Currently: {fmtDateTime(m.scheduled_at)}.</p>
        <div className="field">
          <label htmlFor="when">Date and time ({tzAbbr()})</label>
          <input id="when" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </div>
        {err && (
          <div className="notice warn" role="alert">
            {err.msg}
            {err.canOverride && canOverride && (
              <div style={{ marginTop: 8 }}>
                <button className="btn sm" onClick={() => save(true)}>
                  Override and book anyway
                </button>
              </div>
            )}
          </div>
        )}
        <div className="row" style={{ justifyContent: 'space-between' }}>
          {m.scheduled_at ? (
            <button className="btn ghost" onClick={() => save(false, true)} disabled={busy}>
              Clear time
            </button>
          ) : (
            <span />
          )}
          <button className="btn primary" disabled={!at || busy} onClick={() => save()}>
            Save time
          </button>
        </div>
      </div>
    </Modal>
  );
}
