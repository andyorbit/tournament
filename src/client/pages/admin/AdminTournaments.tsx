import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, del, mediaUrl, put, useApi } from '../../lib/api';
import { useApp } from '../../lib/app';
import type { TournamentConfig } from '../../../shared/engine/types';
import { defaultTournamentConfig } from '../../../shared/defaults';
import { buildFormat, formatChoices, type FormatId, type FormatOptions } from '../../../shared/formats';
import { ConfigEditor, OrderedList } from './ConfigEditor';
import { Avatar, Confirm, ErrorState, Loading, MatchCard, Modal, PartAvatar, SectionTitle, StatusBadge, statusLabel, Sigil } from '../../components/ui';
import { MediaPicker } from '../../components/media';
import { artUrl } from '../../lib/theme';
import { fmtDateTime } from '../../lib/format';
import type { TournamentDetail } from '../../lib/types';
import { FixtureCalendar } from '../Tournament';
import { ThemeEditor } from './AdminBranding';
import { DiscordPostPanel } from './DiscordPost';
import { ChannelNote, InvitePanel, InvitePicker, inviteSummary, type InviteOptions, type InviteResult } from '../../components/InvitePlayers';

interface GameFull {
  id: string;
  name: string;
  factions: { id: string; name: string; status: string; colour: string | null; icon_preset: string | null }[];
  templates: { id: string; name: string; description: string | null; config: TournamentConfig }[];
  terminology: Record<string, string>;
}

export function AdminTournaments() {
  const { tournaments, isRole } = useApp();
  return (
    <div className="stack">
      <div className="row between">
        <h1 style={{ margin: 0, fontSize: '2rem' }}>Tournaments</h1>
        {isRole('admin') && (
          <Link className="btn primary" to="/admin/tournaments/new">
            Create tournament
          </Link>
        )}
      </div>
      <section className="plate">
        <table className="data">
          <thead>
            <tr>
              <th>Name</th>
              <th>Game</th>
              <th>Status</th>
              <th className="n">Players</th>
              <th className="n">Played</th>
            </tr>
          </thead>
          <tbody>
            {tournaments.map((t) => (
              <tr key={t.id}>
                <td>
                  <Link to={`/admin/tournaments/${t.id}`}>{t.name}</Link> {t.isSandbox && <span className="badge warn">sandbox</span>}
                </td>
                <td>{t.gameName}</td>
                <td>
                  <span className="badge">{statusLabel(t.status)}</span>
                </td>
                <td className="n">{t.participantCount}</td>
                <td className="n">
                  {t.played}/{t.totalMatches}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

const STEPS = ['Game & template', 'Details', 'Participants', 'Format & scoring', 'Scheduling & notifications', 'Artwork', 'Preview & launch'];

export function TournamentWizard() {
  const nav = useNavigate();
  const { toast, reloadTournaments } = useApp();
  const games = useApi<{ games: { id: string; name: string; status: string }[] }>('/api/games');
  const players = useApi<{ players: { id: string; display_name: string; avatar_media_id: string | null; faction_name: string | null }[] }>('/api/players');
  const [step, setStep] = useState(0);
  const [gameId, setGameId] = useState('');
  const game = useApi<{ game: GameFull }>(gameId ? `/api/games/${gameId}` : null);
  const [templateId, setTemplateId] = useState('');
  const [fmt, setFmt] = useState<FormatOptions>({ n: 4, encounters: 1, bestOf: 1, finalBestOf: 1, teamSize: 1, flat: true });
  const pickFormat = (id: FormatId, o: FormatOptions = fmt) => {
    setFmt(o);
    setTemplateId(id);
    setConfig(buildFormat(id, o));
  };
  const setFmtOpt = (p: Partial<FormatOptions>) => {
    const o = { ...fmt, ...p };
    const ids = formatChoices(o).map((f) => f.id);
    // Keep the chosen format if it still fits the new size, otherwise pick the recommended one.
    const keep = ids.includes(templateId as FormatId) ? (templateId as FormatId) : formatChoices(o).find((f) => f.recommended)!.id;
    pickFormat(keep, o);
  };
  const [advanced, setAdvanced] = useState(false);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [picked, setPicked] = useState<{ playerId: string; factionId: string }[]>([]);
  // 2v2: pairs chosen in the wizard (or none, so players pick partners themselves).
  const [pairs, setPairs] = useState<{ a: string; b: string; name: string }[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [config, setConfig] = useState<TournamentConfig>(defaultTournamentConfig());
  const [heroArt, setHeroArt] = useState('art:battlefield');
  const [picker, setPicker] = useState(false);
  const [preview, setPreview] = useState<{ ok: boolean; errors?: string[]; warnings?: string[]; basedOn?: number; league?: number; playoff?: number; total?: number; games?: { min: number; max: number }; estimatedHours?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  // Registered players to invite (they opt in) when registration opens.
  const [invitees, setInvitees] = useState<string[]>([]);
  const inviteQ = useApi<InviteOptions>(gameId ? `/api/tournaments/invite-options?game=${gameId}` : null);
  const entered = config.teamSize > 1 ? pairs.flatMap((x) => [x.a, x.b]) : picked.map((x) => x.playerId);
  const toInvite = invitees.filter((id) => !entered.includes(id));
  const [draft, setDraft] = useState(() => localStorage.getItem('wizard-draft'));

  useEffect(() => {
    if (!gameId && games.data?.games[0]) setGameId(games.data.games[0].id);
  }, [games.data, gameId]);
  useEffect(() => {
    if (!templateId) pickFormat(formatChoices(fmt).find((f) => f.recommended)!.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId]);
  // Autosave the wizard as a local draft.
  useEffect(() => {
    localStorage.setItem('wizard-draft', JSON.stringify({ gameId, templateId, name, desc, startsAt, picked, config, heroArt, step }));
  }, [gameId, templateId, name, desc, startsAt, picked, config, heroArt, step]);
  useEffect(() => {
    if (step !== 6) return;
    api<typeof preview>('/api/tournaments/preview', { body: { config, participants: config.teamSize > 1 ? pairs.length : picked.length } }).then(setPreview);
  }, [step, config, picked.length, pairs.length]);

  const create = async (status: 'draft' | 'registration_open' | 'active') => {
    if (toInvite.length && status !== 'registration_open' && !window.confirm(`The ${toInvite.length} invitation${toInvite.length === 1 ? '' : 's'} you selected won't be sent: players can only accept while registration is open. Continue without inviting them?`)) return;
    setBusy(true);
    try {
      const r = await api<{ tournament: { id: string; slug: string } }>('/api/tournaments', { body: { gameId, name, description: desc || null, config, participants: config.teamSize > 1 ? [] : picked.map((p) => ({ playerId: p.playerId, factionId: p.factionId || null })), teams: config.teamSize > 1 ? pairs.map((x) => ({ a: x.a, b: x.b, name: x.name.trim() || null })) : undefined, startsAt: startsAt ? new Date(startsAt).toISOString() : null, status, generate: status === 'active' } });
      // The tournament now exists, so a problem from here on is reported without blocking.
      if (heroArt !== 'art:battlefield') await put(`/api/tournaments/${r.tournament.id}`, { theme: { heroArt } }).catch((e) => toast(`Artwork not saved: ${(e as Error).message}`, 'error'));
      if (status === 'registration_open' && toInvite.length) {
        try {
          const useDiscord = !!inviteQ.data?.channel;
          const sent = await api<InviteResult>(`/api/tournaments/${r.tournament.id}/invitations`, { body: { playerIds: toInvite, discord: useDiscord } });
          toast(inviteSummary(sent, useDiscord), sent.discord.error ? 'error' : 'info');
        } catch (e) {
          toast(`Registration is open, but the invitations were not sent: ${(e as Error).message} Send them from the Participants tab.`, 'error');
        }
      }
      localStorage.removeItem('wizard-draft');
      reloadTournaments();
      toast(status === 'active' ? 'Tournament launched — fixtures generated' : status === 'registration_open' ? 'Registration open' : 'Draft saved');
      nav(`/admin/tournaments/${r.tournament.id}`);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (games.loading || players.loading) return <Loading />;
  const factions = game.data?.game.factions.filter((f) => f.status === 'active') ?? [];
  const term = game.data?.game.terminology ?? {};
  const canNext = [!!gameId && !!templateId, name.trim().length > 0, true, true, true, true, true][step];
  return (
    <div className="stack">
      <h1 style={{ fontSize: '2rem', margin: 0 }}>Create a tournament</h1>
      {draft && step === 0 && (
        <div className="notice row between">
          <span>You have an unfinished tournament draft.</span>
          <span className="row">
            <button
              className="btn sm"
              onClick={() => {
                const d = JSON.parse(draft);
                setGameId(d.gameId);
                setTemplateId(d.templateId);
                setName(d.name);
                setDesc(d.desc);
                setStartsAt(d.startsAt);
                setPicked(d.picked);
                setConfig(d.config);
                setHeroArt(d.heroArt);
                setStep(d.step);
                setDraft(null);
              }}
            >
              Resume
            </button>
            <button className="btn sm ghost" onClick={() => { localStorage.removeItem('wizard-draft'); setDraft(null); }}>
              Discard
            </button>
          </span>
        </div>
      )}
      <ol className="tabs" style={{ listStyle: 'none', padding: 0 }} aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button aria-selected={i === step} aria-current={i === step ? 'step' : undefined} onClick={() => i <= step && setStep(i)} disabled={i > step}>
              {i + 1}. {s}
            </button>
          </li>
        ))}
      </ol>
      <section className="plate">
        {step === 0 && (
          <div className="stack">
            <div className="field">
              <label htmlFor="g">Game</label>
              <select id="g" value={gameId} onChange={(e) => { setGameId(e.target.value); setTemplateId(''); }}>
                {games.data?.games.filter((g) => g.status === 'active').map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-3">
              <div className="field">
                <label htmlFor="fn">How many {fmt.teamSize > 1 ? 'teams' : 'players'}?</label>
                <input id="fn" type="number" min={2} max={64} value={fmt.n} onChange={(e) => setFmtOpt({ n: Math.max(2, Math.min(64, +e.target.value || 2)) })} />
                <div className="hint">Roughly is fine — you can add people later.</div>
              </div>
              <div className="field">
                <label htmlFor="ft">Match type</label>
                <select id="ft" value={fmt.teamSize} onChange={(e) => setFmtOpt({ teamSize: +e.target.value })}>
                  <option value={1}>1v1</option>
                  <option value={2}>2v2 (players pick partners)</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="fe">Each pair meets</label>
                <select id="fe" value={fmt.encounters} onChange={(e) => setFmtOpt({ encounters: +e.target.value })} disabled={templateId === 'knockout'}>
                  {[1, 2, 3, 4].map((x) => (
                    <option key={x} value={x}>{x === 1 ? 'Once' : x === 2 ? 'Twice' : `${x} times`}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="fb">Match length</label>
                <select id="fb" value={fmt.bestOf} onChange={(e) => setFmtOpt({ bestOf: +e.target.value })}>
                  {[1, 3, 5].map((x) => (
                    <option key={x} value={x}>{x === 1 ? 'Single game' : `Best of ${x}`}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ff">Final</label>
                <select id="ff" value={fmt.finalBestOf} onChange={(e) => setFmtOpt({ finalBestOf: +e.target.value })} disabled={templateId === 'league'}>
                  {[1, 3, 5].map((x) => (
                    <option key={x} value={x}>{x === 1 ? 'Single game' : `Best of ${x}`}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="fo">League fixtures</label>
                <select id="fo" value={fmt.flat ? 'open' : 'rounds'} onChange={(e) => setFmtOpt({ flat: e.target.value === 'open' })} disabled={templateId === 'knockout'}>
                  <option value="open">Open pool: play whenever</option>
                  <option value="rounds">In rounds</option>
                </select>
              </div>
            </div>
            <label>Format</label>
            <div className="grid grid-2">
              {formatChoices(fmt).map((f) => (
                <button key={f.id} className="plate tight" style={{ textAlign: 'left', cursor: 'pointer', borderColor: f.id === templateId ? 'var(--primary)' : undefined, color: 'var(--text)' }} onClick={() => pickFormat(f.id)} aria-pressed={f.id === templateId}>
                  <div className="row between">
                    <strong>{f.name}</strong>
                    <span className="row" style={{ gap: 6 }}>
                      {f.recommended && <span className="badge gold">Suggested</span>}
                      <span className="badge">{f.matches} match{f.matches === 1 ? '' : 'es'}</span>
                    </span>
                  </div>
                  <div className="small muted">{f.description}</div>
                </button>
              ))}
            </div>
            <details>
              <summary className="small muted">Saved templates and blank setup</summary>
              <div className="grid grid-2" style={{ marginTop: '0.75rem' }}>
                {game.data?.game.templates.map((t) => (
                  <button key={t.id} className="plate tight" style={{ textAlign: 'left', cursor: 'pointer', borderColor: t.id === templateId ? 'var(--primary)' : undefined, color: 'var(--text)' }} onClick={() => { setTemplateId(t.id); setConfig(structuredClone(t.config)); }} aria-pressed={t.id === templateId}>
                    <strong>{t.name}</strong>
                    <div className="small muted">{t.description}</div>
                  </button>
                ))}
                <button className="plate tight" style={{ textAlign: 'left', cursor: 'pointer', color: 'var(--text)', borderColor: templateId === 'blank' ? 'var(--primary)' : undefined }} onClick={() => { setTemplateId('blank'); setConfig(defaultTournamentConfig()); setAdvanced(true); }}>
                  <strong>Start from defaults</strong>
                  <div className="small muted">Configure every stage yourself.</div>
                </button>
              </div>
            </details>
          </div>
        )}
        {step === 1 && (
          <div className="stack">
            <div className="field">
              <label htmlFor="n">Tournament name</label>
              <input id="n" type="text" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Winter Campaign 2026" />
            </div>
            <div className="field">
              <label htmlFor="d">Description</label>
              <textarea id="d" maxLength={4000} value={desc} onChange={(e) => setDesc(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="s">Start date (optional)</label>
              <input id="s" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
            </div>
          </div>
        )}
        {step === 2 && config.teamSize > 1 && (
          <div className="stack">
            <div className="notice">
              <strong>2v2: who partners with whom?</strong> Either pair the teams here, or leave this empty and choose <strong>Open registration</strong> at the last step: each player then picks a partner on the tournament page, and you generate fixtures once the teams are in. You can also pair or split teams later on the Participants tab.
            </div>
            <div className="grid grid-2">
              <div>
                <h3 className="ui small muted">{pending ? `Pick a partner for ${players.data?.players.find((p) => p.id === pending)?.display_name}` : 'Click two players to pair them'}</h3>
                <div className="stack-sm">
                  {players.data?.players
                    .filter((p) => !pairs.some((x) => x.a === p.id || x.b === p.id))
                    .map((p) => (
                      <button
                        key={p.id}
                        className="drag-item"
                        style={{ width: '100%', color: 'var(--text)', borderColor: pending === p.id ? 'var(--primary)' : undefined }}
                        aria-pressed={pending === p.id}
                        onClick={() => {
                          if (!pending) setPending(p.id);
                          else if (pending === p.id) setPending(null);
                          else {
                            setPairs([...pairs, { a: pending, b: p.id, name: '' }]);
                            setPending(null);
                          }
                        }}
                      >
                        <Avatar mediaId={p.avatar_media_id} name={p.display_name} size={28} />
                        <span className="grow" style={{ textAlign: 'left' }}>{p.display_name}</span>
                        <span className="small muted">{p.faction_name}</span>
                      </button>
                    ))}
                </div>
              </div>
              <div>
                <h3 className="ui small muted">Teams ({pairs.length})</h3>
                <div className="stack-sm">
                  {pairs.map((x, i) => {
                    const pa = players.data?.players.find((p) => p.id === x.a);
                    const pb = players.data?.players.find((p) => p.id === x.b);
                    return (
                      <div key={x.a + x.b} className="drag-item">
                        <span className="team-avatar">
                          <Avatar mediaId={pa?.avatar_media_id} name={pa?.display_name ?? '?'} size={28} />
                          <Avatar mediaId={pb?.avatar_media_id} name={pb?.display_name ?? '?'} size={28} />
                        </span>
                        <input type="text" className="grow" maxLength={60} placeholder={`${pa?.display_name} & ${pb?.display_name}`} value={x.name} onChange={(e) => setPairs(pairs.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} aria-label="Team name (optional)" />
                        <button className="btn sm ghost" onClick={() => setPairs(pairs.filter((_, j) => j !== i))} aria-label="Split team">
                          Split
                        </button>
                      </div>
                    );
                  })}
                  {!pairs.length && <p className="small muted">No teams yet.</p>}
                </div>
              </div>
            </div>
          </div>
        )}
        {step === 2 && config.teamSize <= 1 && (
          <div className="stack">
            <p className="small muted">
              Choose the players who are already signed up, in seeding order (drag to reorder). It's fine to add only yourself, or nobody: open registration at the last step, then send invitation links that join this tournament. {config.factionLock ? `${term.faction ?? 'Faction'}s are locked once the tournament starts.` : ''} Need someone who isn't listed? Add them in <Link to="/admin/people">Players & access</Link>.
            </p>
            <div className="grid grid-2">
              <div>
                <h3 className="ui small muted">Available</h3>
                <div className="stack-sm">
                  {players.data?.players.filter((p) => !picked.some((x) => x.playerId === p.id)).map((p) => (
                    <button key={p.id} className="drag-item" style={{ width: '100%', color: 'var(--text)' }} onClick={() => setPicked([...picked, { playerId: p.id, factionId: factions.find((f) => f.name === p.faction_name)?.id ?? '' }])}>
                      <Avatar mediaId={p.avatar_media_id} name={p.display_name} size={28} />
                      <span className="grow" style={{ textAlign: 'left' }}>
                        {p.display_name}
                      </span>
                      <span className="small">Add →</span>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <h3 className="ui small muted">
                  Participants ({picked.length}/{config.maxParticipants})
                </h3>
                <OrderedList
                  items={picked.map((p) => p.playerId)}
                  label="Seeding order"
                  onChange={(ids) => setPicked(ids.map((id) => picked.find((p) => p.playerId === id)!))}
                  render={(id) => players.data?.players.find((p) => p.id === id)?.display_name ?? id}
                />
                {picked.length > 0 && factions.length > 0 && (
                  <div className="stack-sm" style={{ marginTop: '1rem' }}>
                    <h3 className="ui small muted">{term.faction ?? 'Faction'}s</h3>
                    {picked.map((p, i) => (
                      <div key={p.playerId} className="row nowrap">
                        <span className="grow">{players.data?.players.find((x) => x.id === p.playerId)?.display_name}</span>
                        <select aria-label="Faction" value={p.factionId} onChange={(e) => setPicked(picked.map((x, j) => (j === i ? { ...x, factionId: e.target.value } : x)))} style={{ width: 'auto' }}>
                          <option value="">Player chooses</option>
                          {factions.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
        {step === 3 && (
          <div className="stack">
            <div className="segmented" role="group" aria-label="Mode">
              <button aria-pressed={!advanced} onClick={() => setAdvanced(false)}>
                Simple
              </button>
              <button aria-pressed={advanced} onClick={() => setAdvanced(true)}>
                Advanced
              </button>
            </div>
            <ConfigEditor value={config} onChange={setConfig} advanced={advanced} />
          </div>
        )}
        {step === 4 && (
          <div className="stack">
            <p>
              Default schedule: {config.schedule.start}–{config.schedule.end} {config.schedule.timezone}, up to {config.concurrency} matches at once. You can generate suggested times after launch in the tournament's admin page.
            </p>
            <p>
              Notifications use the community rules (reminders 24 h, 1 h and 10 min before each match, plus scheduling, cancellation, playoff and champion announcements). Edit them in <Link to="/admin/notifications">Notifications</Link>; Discord channels are set per tournament after creation.
            </p>
          </div>
        )}
        {step === 5 && (
          <div className="stack">
            <div className="cover-card" style={{ maxWidth: 640 }}>
              <div className="art" style={{ backgroundImage: `url(${artUrl(heroArt)})` }} />
              <div className="ov" />
              <div className="txt">
                <div className="t">{name || 'Your tournament'}</div>
              </div>
            </div>
            <button className="btn" onClick={() => setPicker(true)}>
              Choose hero artwork
            </button>
            <p className="small muted">More branding (colours, fonts, overlays) can be set after creation.</p>
          </div>
        )}
        {step === 6 && (
          <div className="stack">
            {!preview ? (
              <Loading />
            ) : !preview.ok ? (
              <div className="notice bad">
                <strong>This configuration can't work yet:</strong>
                <ul>
                  {preview.errors?.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <>
              {!!preview.warnings?.length && (
                <div className="notice warn">
                  <strong>Ready to open for sign-ups, but not to launch yet:</strong>
                  <ul>
                    {preview.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                  Choose <strong>Open registration</strong> below, invite your players, then launch from the tournament's admin page (Control → Generate fixtures, then set the status to Active).
                </div>
              )}
              {preview.basedOn !== picked.length && <p className="small muted">Estimates below assume {preview.basedOn} players (your maximum).</p>}
              <div className="grid grid-3">
                <div className="plate kpi">
                  <b>{preview.league}</b>
                  <span>League matches</span>
                </div>
                <div className="plate kpi">
                  <b>{preview.playoff}</b>
                  <span>Playoff matches</span>
                </div>
                <div className="plate kpi">
                  <b>{preview.total}</b>
                  <span>Competitive matches</span>
                </div>
                <div className="plate kpi">
                  <b>
                    {preview.games?.min}–{preview.games?.max}
                  </b>
                  <span>Individual games</span>
                </div>
                <div className="plate kpi">
                  <b>≈ {preview.estimatedHours} h</b>
                  <span>Playing time (sequential rounds)</span>
                </div>
              </div>
              </>
            )}
            <section className="plate tight stack-sm">
              <h3 style={{ margin: 0 }}>Invite registered players</h3>
              <p className="small muted" style={{ margin: 0 }}>They get an invitation when you press Open registration, and choose whether to accept.</p>
              {inviteQ.data ? (
                <>
                  <InvitePicker options={inviteQ.data} selected={toInvite} onChange={setInvitees} exclude={entered} />
                  {toInvite.length > 0 && <ChannelNote channel={inviteQ.data.channel} />}
                </>
              ) : inviteQ.error ? (
                <ErrorState error={inviteQ.error} retry={inviteQ.reload} />
              ) : (
                <Loading />
              )}
            </section>
            <p className="small muted">You can simulate this tournament with fake results first: create it, then use “Copy into sandbox” on its admin page.</p>
            <div className="row">
              <button className="btn" disabled={busy} onClick={() => create('draft')}>
                Save as draft
              </button>
              <button className="btn" disabled={busy || !preview?.ok} onClick={() => create('registration_open')}>
                {toInvite.length ? `Open registration & send ${toInvite.length} invitation${toInvite.length === 1 ? '' : 's'}` : 'Open registration'}
              </button>
              <button className="btn primary lg" disabled={busy || !preview?.ok || !!preview?.warnings?.length} onClick={() => create('active')}>
                Launch & generate fixtures
              </button>
            </div>
          </div>
        )}
      </section>
      <div className="row between">
        <button className="btn ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>
          ← Back
        </button>
        {step < STEPS.length - 1 && (
          <button className="btn primary" disabled={!canNext} onClick={() => setStep(step + 1)}>
            Next →
          </button>
        )}
      </div>
      {picker && <MediaPicker onPick={(r) => { setHeroArt(r); setPicker(false); }} onClose={() => setPicker(false)} />}
    </div>
  );
}

const TABS = ['Control', 'Participants', 'Rules', 'Fixtures & results', 'Standings', 'Discord', 'Branding', 'Data & recovery'];

export function TournamentManage() {
  const { id } = useParams();
  const q = useApi<TournamentDetail>(`/api/tournaments/${id}`);
  const { isRole } = useApp();
  const admin = isRole('admin');
  // Moderators manage players and post to Discord; everything else is for administrators.
  const visible = TABS.map((_, i) => i).filter((i) => admin || i === 1 || i === 5);
  const [tab, setTab] = useState(admin ? 0 : 1);
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  const d = q.data;
  return (
    <div className="stack">
      <div className="row between">
        <div>
          <div className="ui small muted">Manage tournament</div>
          <h1 style={{ margin: 0, fontSize: '1.8rem' }}>{d.tournament.name}</h1>
        </div>
        <div className="row">
          <span className="badge">{statusLabel(d.tournament.status)}</span>
          <Link className="btn sm" to={`/t/${d.tournament.slug}`}>
            View public page
          </Link>
        </div>
      </div>
      {d.tournament.isSandbox && <div className="sim-banner">Sandbox — isolated simulation. Nothing here notifies anyone or touches real standings.</div>}
      <div className="tabs" role="tablist">
        {visible.map((i) => (
          <button key={TABS[i]} role="tab" aria-selected={tab === i} onClick={() => setTab(i)}>
            {TABS[i]}
          </button>
        ))}
      </div>
      {tab === 0 && <Control d={d} reload={q.reload} />}
      {tab === 1 && <Participants d={d} reload={q.reload} />}
      {tab === 1 && !d.tournament.isSandbox && <InvitePanel d={d} onDone={q.reload} />}
      {tab === 2 && <RulesTab d={d} reload={q.reload} />}
      {tab === 3 && <FixturesTab d={d} reload={q.reload} />}
      {tab === 4 && <StandingsTools d={d} reload={q.reload} />}
      {tab === 5 && (admin ? <DiscordTab d={d} reload={q.reload} /> : <DiscordPostPanel d={d} />)}
      {tab === 6 && <BrandingTab d={d} reload={q.reload} />}
      {tab === 7 && <DataTab d={d} reload={q.reload} />}
    </div>
  );
}

type TabProps = { d: TournamentDetail; reload: () => void };

function useAction() {
  const { toast } = useApp();
  return async (fn: () => Promise<unknown>, ok: string) => {
    try {
      const r = (await fn()) as { ok?: boolean; errors?: string[] } | null;
      // Some actions apply what they can and report the rest.
      if (r && typeof r === 'object' && r.ok === false) throw new Error(r.errors?.length ? `Not everything was applied: ${[...new Set(r.errors)].join('; ')}` : 'That could not be completed');
      toast(ok);
      return true;
    } catch (e) {
      toast((e as Error).message, 'error');
      return false;
    }
  };
}

const NEXT: Record<string, string[]> = {
  draft: ['registration_open', 'scheduled', 'active', 'cancelled'],
  registration_open: ['registration_closed', 'active', 'draft', 'cancelled'],
  registration_closed: ['scheduled', 'active', 'registration_open', 'cancelled'],
  scheduled: ['active', 'draft', 'cancelled'],
  active: ['paused', 'completed', 'cancelled'],
  paused: ['active', 'cancelled'],
  completed: ['archived', 'active'],
  archived: ['completed'],
  cancelled: ['draft', 'archived'],
};

function Control({ d, reload }: TabProps) {
  const act = useAction();
  const { reloadTournaments } = useApp();
  const [confirm, setConfirm] = useState<null | 'playoffsReset' | 'reset' | 'force'>(null);
  const [gen, setGen] = useState(false);
  const league = d.stages.find((s) => s.type === 'round_robin');
  const leagueMatches = d.matches.filter((m) => m.stage_id === league?.id);
  const playoffMatches = d.matches.filter((m) => m.bracket_key);
  const t = d.tournament;
  const genPlayoffs = async (force = false) => {
    try {
      await api(`/api/tournaments/${t.id}/playoffs`, { body: { force } });
      reload();
    } catch (e) {
      if ((e as ApiError).code === 'league_incomplete') setConfirm('force');
      else alert((e as Error).message);
    }
  };
  return (
    <div className="stack">
      <section className="plate">
        <SectionTitle as="h3">Lifecycle</SectionTitle>
        <div className="row">
          <span>
            Current status: <strong>{statusLabel(t.status)}</strong>
          </span>
          {NEXT[t.status]?.map((s) => (
            <button key={s} className={`btn sm ${s === 'active' ? 'primary' : ''}`} onClick={async () => { if (await act(() => put(`/api/tournaments/${t.id}`, { status: s }), `Now ${statusLabel(s)}`)) { reload(); reloadTournaments(); } }}>
              → {statusLabel(s)}
            </button>
          ))}
        </div>
      </section>
      <div className="grid grid-2">
        <section className="plate">
          <SectionTitle as="h3">League</SectionTitle>
          {league ? (
            <div className="stack-sm">
              <div>
                {leagueMatches.filter((m) => m.status === 'completed').length} of {leagueMatches.length} played.
              </div>
              {gen && <GenerateDialog d={d} onClose={() => setGen(false)} onDone={() => { setGen(false); reload(); }} />}
              <button className="btn" onClick={() => setGen(true)}>
                {leagueMatches.length ? 'Regenerate unplayed fixtures' : 'Generate fixtures'}
              </button>
              <p className="tiny muted">Regenerating keeps every played or in-progress match and only rebuilds the rest (e.g. after adding or withdrawing a player).</p>
            </div>
          ) : (
            <p className="muted">No league stage.</p>
          )}
        </section>
        <section className="plate">
          <SectionTitle as="h3">Playoffs</SectionTitle>
          {d.bracket ? (
            <div className="stack-sm">
              {playoffMatches.length ? (
                <>
                  <div>
                    {playoffMatches.filter((m) => m.status === 'completed').length} of {playoffMatches.length} played.
                  </div>
                  {d.bracket.cfg.wildcardCriterion === 'admin' && d.bracket.cfg.format === 'wildcard_six' && <WildcardPicker d={d} reload={reload} />}
                  {d.bracket.cfg.semiPairing === 'manual' && <PoolPicker d={d} reload={reload} />}
                  <button className="btn" onClick={() => setConfirm('playoffsReset')}>
                    Reset playoffs (league untouched)
                  </button>
                </>
              ) : (
                <button className="btn primary" onClick={() => genPlayoffs()}>
                  Generate playoffs from the league table
                </button>
              )}
            </div>
          ) : (
            <p className="muted">No playoff stage.</p>
          )}
        </section>
      </div>
      <section className="plate">
        <SectionTitle as="h3">Danger zone</SectionTitle>
        <button className="btn danger" onClick={() => setConfirm('reset')}>
          Reset the whole tournament
        </button>
        <p className="tiny muted">Deletes all matches and point adjustments (a snapshot is saved first and can be restored from “Data & recovery”).</p>
      </section>
      {confirm === 'playoffsReset' && <Confirm title="Reset the playoffs?" danger body="All playoff matches and results are removed. League results stay. A snapshot is saved first." confirmText="Reset playoffs" onConfirm={async () => { await api(`/api/tournaments/${t.id}/playoffs/reset`, { body: {} }); reload(); }} onClose={() => setConfirm(null)} />}
      {confirm === 'reset' && <Confirm title="Reset the entire tournament?" danger typeToConfirm={t.name} body="Every match, result and adjustment is removed and the tournament returns to draft. A snapshot is saved first." confirmText="Reset everything" onConfirm={async () => { await api(`/api/tournaments/${t.id}/reset`, { body: { confirmName: t.name } }); reload(); }} onClose={() => setConfirm(null)} />}
      {confirm === 'force' && <Confirm title="League not finished" body="Some league matches are unplayed. Generate the playoffs from the current table anyway? Unplayed league matches will stay in the fixture list." confirmText="Generate anyway" onConfirm={() => genPlayoffs(true)} onClose={() => setConfirm(null)} />}
    </div>
  );
}

function WildcardPicker({ d, reload }: TabProps) {
  const losers = d.matches.filter((m) => m.bracket_key?.startsWith('R1') && m.status === 'completed').map((m) => (m.winner === m.participant_a ? m.participant_b : m.participant_a));
  const byId = new Map(d.participants.map((p) => [p.id, p]));
  if (!losers.length) return <p className="small muted">The wildcard can be chosen once the quarter-finals are complete.</p>;
  return (
    <div className="field">
      <label htmlFor="wcp">Wildcard (administrator selection)</label>
      <select id="wcp" value={d.bracket?.state.wildcard ?? ''} onChange={async (e) => { await api(`/api/tournaments/${d.tournament.id}/wildcard`, { body: { participantId: e.target.value || null } }); reload(); }}>
        <option value="">— choose —</option>
        {losers.map((id) => (
          <option key={id!} value={id!}>
            {byId.get(id!)?.display_name}
          </option>
        ))}
      </select>
    </div>
  );
}

function PoolPicker({ d, reload }: TabProps) {
  const [order, setOrder] = useState<string[]>(d.bracket?.state.pools?.SF ?? []);
  const byId = new Map(d.participants.map((p) => [p.id, p]));
  return (
    <div className="stack-sm">
      <label>Semi-final draw (1st plays 4th, 2nd plays 3rd)</label>
      <OrderedList items={order.length ? order : d.participants.filter((p) => p.status === 'active').slice(0, 4).map((p) => p.id)} label="Semi-final order" onChange={setOrder} render={(id) => byId.get(id)?.display_name ?? id} />
      <button className="btn sm" onClick={async () => { await api(`/api/tournaments/${d.tournament.id}/wildcard`, { body: { participantId: d.bracket?.state.wildcard ?? null, poolOrder: order } }); reload(); }}>
        Save pairings
      </button>
    </div>
  );
}

function Participants({ d, reload }: TabProps) {
  const { toast, isRole } = useApp();
  const [newName, setNewName] = useState('');
  const late = d.lateEntry;
  const players = useApi<{ players: { id: string; display_name: string }[] }>('/api/players');
  const game = useApi<{ game: GameFull }>(`/api/games/${d.tournament.gameId}`);
  const act = useAction();
  const [add, setAdd] = useState('');
  const [withdraw, setWithdraw] = useState<string | null>(null);
  const active = d.participants.filter((p) => p.status === 'active');
  const teamEvent = d.tournament.config.teamSize > 1;
  const [pairA, setPairA] = useState('');
  const [pairB, setPairB] = useState('');
  const [teamName, setTeamName] = useState('');
  const teamed = new Set(active.flatMap((p) => (p.members ?? []).map((m) => m.player_id)));
  const free = (players.data?.players ?? []).filter((p) => !teamed.has(p.id));
  const soloEntrants = teamEvent ? active.filter((p) => !p.members?.length) : [];
  const [shuffling, setShuffling] = useState(false);
  const randomTeams = async () => {
    if (!window.confirm(`Pair these ${soloEntrants.length} players into random teams?${soloEntrants.length % 2 ? ' One will be left over.' : ''} You can split and re-pair any team afterwards.`)) return;
    setShuffling(true);
    const ids = soloEntrants.map((p) => p.player_id).sort(() => Math.random() - 0.5);
    try {
      for (let i = 0; i + 1 < ids.length; i += 2) await api(`/api/tournaments/${d.tournament.id}/teams`, { body: { playerId: ids[i], partnerId: ids[i + 1], name: null, overrideCutoff: true } });
      toast('Teams paired — check them below');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setShuffling(false);
      reload();
    }
  };
  return (
    <section className="plate stack">
      <SectionTitle as="h3" right={teamEvent ? <Link className="btn sm primary" to={`/t/${d.tournament.slug}/draw`}>🎴 Live team draw</Link> : undefined}>{teamEvent ? `Teams (${active.length})` : `Participants (${active.length})`}</SectionTitle>
      <table className="data">
        <thead>
          <tr>
            <th className="n">Seed</th>
            <th>Player</th>
            <th>{game.data?.game.terminology.faction ?? 'Faction'}</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {d.participants.map((p) => (
            <tr key={p.id}>
              <td className="n">
                <input type="number" min={1} defaultValue={p.seed ?? ''} aria-label={`Seed for ${p.display_name}`} style={{ width: 64 }} onBlur={async (e) => { if (+e.target.value !== p.seed) { await act(() => put(`/api/tournaments/${d.tournament.id}/participants/${p.id}`, { seed: +e.target.value }), 'Seed saved'); reload(); } }} />
              </td>
              <td>
                <span className="who">
                  <PartAvatar p={p} size={40} />
                  <span>
                    {p.display_name}
                    {p.members && <span className="small muted" style={{ display: 'block' }}>{p.members.map((m) => m.display_name).join(' & ')}</span>}
                  </span>
                </span>
              </td>
              <td>
                {p.members?.length ? (
                  <div className="stack-sm">
                    {p.members.map((m) => (
                      <div key={m.player_id} className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <span className="small" style={{ minWidth: 90 }}>{m.display_name}</span>
                        <select
                          value={m.chosen_faction_id ?? ''}
                          aria-label={`Faction for ${m.display_name}`}
                          style={{ width: 'auto' }}
                          onChange={async (e) => { await act(() => put(`/api/tournaments/${d.tournament.id}/teams/${p.id}/faction`, { playerId: m.player_id, factionId: e.target.value || null }), 'Faction updated'); reload(); }}
                        >
                          <option value="">Not chosen</option>
                          {game.data?.game.factions.filter((f) => f.status === 'active').map((f) => (
                            <option key={f.id} value={f.id}>{f.name}</option>
                          ))}
                        </select>
                        <button
                          className={`btn sm ${m.faction_locked_at ? '' : 'ghost'}`}
                          title={m.faction_locked_at ? 'Locked in — click to unlock' : 'Lock this faction in'}
                          disabled={!m.chosen_faction_id}
                          onClick={async () => { await act(() => put(`/api/tournaments/${d.tournament.id}/teams/${p.id}/faction`, { playerId: m.player_id, factionId: m.chosen_faction_id ?? null, lock: !m.faction_locked_at }), m.faction_locked_at ? 'Unlocked' : 'Locked in'); reload(); }}
                        >
                          {m.faction_locked_at ? '🔒' : '🔓'}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                <>
                <select value={p.faction_id ?? ''} aria-label={`Faction for ${p.display_name}`} onChange={async (e) => { await act(() => put(`/api/tournaments/${d.tournament.id}/participants/${p.id}`, { factionId: e.target.value || null }), 'Faction updated'); reload(); }} style={{ width: 'auto' }}>
                  <option value="">—</option>
                  {game.data?.game.factions.map((f) => (
                    <option key={f.id} value={f.id} disabled={f.status !== 'active' && f.id !== p.faction_id}>
                      {f.name}
                    </option>
                  ))}
                </select>{' '}
                <Sigil preset={p.faction_preset} colour={p.faction_colour} size={16} />
                </>
                )}
              </td>
              <td>
                <span className="badge">{p.status}</span>
              </td>
              <td>
                {p.status === 'active' && p.members && (
                  <button
                    className="btn sm ghost"
                    onClick={async () => {
                      if (!window.confirm(`Split ${p.display_name}? Both players stay in the tournament, waiting for a partner. Their unplayed fixtures are removed. Teams that have played must be withdrawn instead.`)) return;
                      try {
                        await api(`/api/tournaments/${d.tournament.id}/teams/${p.id}`, { method: 'DELETE' });
                        toast('Team split');
                        reload();
                      } catch (e) {
                        toast((e as Error).message, 'error');
                      }
                    }}
                  >
                    Split
                  </button>
                )}{' '}
                {p.status === 'active' && isRole('admin') && (
                  <button className="btn sm" onClick={() => setWithdraw(p.id)}>
                    Withdraw / remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {teamEvent && soloEntrants.length > 0 && (
        <div className="notice warn">
          <strong>
            {soloEntrants.length} player{soloEntrants.length === 1 ? ' is' : 's are'} entered on their own, not in a team:
          </strong>{' '}
          {soloEntrants.map((p) => p.display_name).join(', ')}. Pair them below (their unplayed solo fixtures are removed when they join a team), or
          <button className="btn sm" style={{ marginLeft: 8 }} disabled={shuffling || soloEntrants.length < 2} onClick={randomTeams}>
            {shuffling ? 'Pairing…' : 'Pair them randomly'}
          </button>{' '}
          or run the <Link to={`/t/${d.tournament.slug}/draw`}>live team draw</Link>.
          <div className="small muted" style={{ marginTop: 6 }}>You can split any team that hasn't played and pair the players differently. Then use Control → Generate fixtures, which shows the match-ups before creating them.</div>
        </div>
      )}
      {teamEvent ? (
        <div className="row">
          <select value={pairA} onChange={(e) => setPairA(e.target.value)} aria-label="First player" style={{ width: 'auto' }}>
            <option value="">Player…</option>
            {free.map((p) => (
              <option key={p.id} value={p.id} disabled={p.id === pairB}>{p.display_name}</option>
            ))}
          </select>
          <span className="muted">&amp;</span>
          <select value={pairB} onChange={(e) => setPairB(e.target.value)} aria-label="Partner" style={{ width: 'auto' }}>
            <option value="">Partner…</option>
            {free.map((p) => (
              <option key={p.id} value={p.id} disabled={p.id === pairA}>{p.display_name}</option>
            ))}
          </select>
          <input value={teamName} onChange={(e) => setTeamName(e.target.value)} maxLength={40} placeholder="Team name (optional)" aria-label="Team name" style={{ width: 200 }} />
          <button
            className="btn"
            disabled={!pairA || !pairB || late.closed}
            onClick={async () => {
              const past = late.leagueStarted && !late.open;
              if (past && !window.confirm(`The league is ${late.percent}% played, past the cut-off. Add this team anyway?`)) return;
              try {
                const r = await api<{ name: string; created: number }>(`/api/tournaments/${d.tournament.id}/teams`, { body: { playerId: pairA, partnerId: pairB, name: teamName || null, overrideCutoff: past } });
                toast(`Team ${r.name} added${r.created ? ` with ${r.created} fixtures` : ''}`);
                setPairA('');
                setPairB('');
                setTeamName('');
                reload();
              } catch (e) {
                toast((e as Error).message, 'error');
              }
            }}
          >
            Add team
          </button>
        </div>
      ) : (
        <>
      <div className="row">
        <select value={add} onChange={(e) => setAdd(e.target.value)} aria-label="Player to add" style={{ width: 'auto' }}>
          <option value="">Add a player…</option>
          {players.data?.players.filter((p) => !active.some((x) => x.player_id === p.id)).map((p) => (
            <option key={p.id} value={p.id}>
              {p.display_name}
            </option>
          ))}
        </select>
        <button
          className="btn"
          disabled={!add || late.closed}
          onClick={async () => {
            const past = late.leagueStarted && !late.open;
            if (past && !window.confirm(`The league is ${late.percent}% played, past the ${late.untilPercent}% cut-off. The new player may not finish their matches before the playoffs. Add anyway?`)) return;
            try {
              const r = await api<{ created: number; newRounds: number; raisedMax?: number }>(`/api/tournaments/${d.tournament.id}/participants`, { body: { playerId: add, overrideCutoff: past } });
              toast(
                late.leagueStarted
                  ? `Player added with ${r.created} new fixtures${r.newRounds ? ` (${r.newRounds} catch-up round${r.newRounds > 1 ? 's' : ''} added)` : ''}. Existing matches weren't changed.${r.raisedMax ? ` Max players raised to ${r.raisedMax}.` : ''}`
                  : `Player added${r.raisedMax ? `; max players raised to ${r.raisedMax}` : ''}`,
              );
              setAdd('');
              reload();
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          }}
        >
          {late.leagueStarted && !late.open && !late.closed ? 'Add anyway' : 'Add'}
        </button>
      </div>
      <div className="row">
        <input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={40} placeholder="Or a new player's name" aria-label="New player name" style={{ width: 220 }} />
        <button
          className="btn"
          disabled={!newName.trim() || late.closed}
          onClick={async () => {
            try {
              const r = await api<{ id: string }>('/api/players', { body: { displayName: newName.trim() } });
              const past = late.leagueStarted && !late.open;
              const a2 = await api<{ created: number }>(`/api/tournaments/${d.tournament.id}/participants`, { body: { playerId: r.id, overrideCutoff: past } });
              toast(`${newName.trim()} created and added${a2.created ? ` with ${a2.created} fixtures` : ''}. Send them an invitation that claims this player so they can sign in.`);
              setNewName('');
              reload();
              players.reload();
            } catch (e) {
              toast((e as Error).message, 'error');
            }
          }}
        >
          Create &amp; add
        </button>
      </div>
        </>
      )}
      {late.leagueStarted && (
        <p className={`small ${late.closed || !late.open ? 'notice warn' : 'muted'}`}>
          {late.closed
            ? 'The league has finished or the playoffs have started, so no more players can be added.'
            : `Late entry: the league is ${late.percent}% played (cut-off ${late.untilPercent}%). Adding a player creates ${late.newMatches} new matches — one against each current player — placed in upcoming rounds where both players are free, or in catch-up rounds at the end. Booked matches, times and reminders are not changed.`}
        </p>
      )}
      {withdraw && (
        <WithdrawDialog
          name={d.participants.find((p) => p.id === withdraw)!.display_name}
          played={d.matches.filter((m) => m.status === 'completed' && (m.participant_a === withdraw || m.participant_b === withdraw)).length}
          onClose={() => setWithdraw(null)}
          onConfirm={async (mode) => {
            if (mode === 'remove') await del(`/api/tournaments/${d.tournament.id}/participants/${withdraw}`);
            else await put(`/api/tournaments/${d.tournament.id}/participants/${withdraw}`, { status: 'withdrawn', voidResults: mode === 'void' });
            reload();
          }}
        />
      )}
    </section>
  );
}

function WithdrawDialog({ name, played, onClose, onConfirm }: { name: string; played: number; onClose: () => void; onConfirm: (m: 'keep' | 'void' | 'remove') => Promise<void> }) {
  const [mode, setMode] = useState<'keep' | 'void' | 'remove'>(played ? 'keep' : 'remove');
  return (
    <Confirm
      title={`Withdraw ${name}?`}
      danger
      confirmText="Confirm"
      body={
        <div className="stack-sm">
          <p>Their unplayed matches will be cancelled. {played ? `They have ${played} completed match(es) — decide what happens to those results:` : ''}</p>
          {played > 0 ? (
            <>
              <label className="check">
                <input type="radio" name="wd" checked={mode === 'keep'} onChange={() => setMode('keep')} /> Keep their results (opponents keep their points)
              </label>
              <label className="check">
                <input type="radio" name="wd" checked={mode === 'void'} onChange={() => setMode('void')} /> Void their league results (removed from the table)
              </label>
            </>
          ) : (
            <label className="check">
              <input type="radio" name="wd" checked={mode === 'remove'} onChange={() => setMode('remove')} /> Remove them completely
            </label>
          )}
          <p className="tiny muted">A snapshot is saved first.</p>
        </div>
      }
      onConfirm={() => onConfirm(mode)}
      onClose={onClose}
    />
  );
}

function RulesTab({ d, reload }: TabProps) {
  const [cfg, setCfg] = useState<TournamentConfig>(structuredClone(d.tournament.config));
  const [applies, setApplies] = useState<'future' | 'retrospective'>('future');
  const [note, setNote] = useState('');
  const [impact, setImpact] = useState<string[] | null>(null);
  const { toast } = useApp();
  const save = async (confirm = false) => {
    try {
      const r = await put<{ needsConfirmation?: boolean; impact?: string[]; version?: number }>(`/api/tournaments/${d.tournament.id}/rules`, { config: cfg, applies, note: note || undefined, confirm });
      if (r.needsConfirmation) setImpact(r.impact ?? []);
      else {
        toast(`Rules saved as version ${r.version}`);
        setImpact(null);
        reload();
      }
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  return (
    <section className="plate stack">
      <SectionTitle as="h3" right={<span className="badge">Version {d.tournament.rulesVersion}</span>}>Rules</SectionTitle>
      <ConfigEditor value={cfg} onChange={setCfg} advanced />
      <fieldset>
        <legend>Save as a new rules version</legend>
        <div className="row">
          <label className="check">
            <input type="radio" name="ap" checked={applies === 'future'} onChange={() => setApplies('future')} /> Applies to future matches
          </label>
          <label className="check">
            <input type="radio" name="ap" checked={applies === 'retrospective'} onChange={() => setApplies('retrospective')} /> Retrospective (all matches)
          </label>
        </div>
        <div className="field">
          <label htmlFor="rn">Change note (shown in rule history)</label>
          <input id="rn" type="text" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button className="btn primary" onClick={() => save()}>
          Save rules
        </button>
      </fieldset>
      {impact && (
        <Confirm
          title="This change affects completed matches"
          body={
            <ul>
              {impact.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          }
          confirmText="Apply anyway"
          onConfirm={() => save(true)}
          onClose={() => setImpact(null)}
        />
      )}
    </section>
  );
}

function FixturesTab({ d, reload }: TabProps) {
  const byId = useMemo(() => new Map(d.participants.map((p) => [p.id, p])), [d.participants]);
  const [sugg, setSugg] = useState<{ matchId: string; at: string; assumptions: string }[] | null>(null);
  const [from, setFrom] = useState(new Date().toISOString().slice(0, 10));
  const cfg = d.tournament.config;
  const act = useAction();
  const [manual, setManual] = useState({ a: '', b: '', label: 'Tiebreak match' });
  return (
    <div className="stack">
      <section className="plate">
        <SectionTitle as="h3">Suggest a schedule</SectionTitle>
        <p className="small muted">
          Fits unscheduled fixtures into {cfg.schedule.start}–{cfg.schedule.end} ({cfg.schedule.timezone}) on the chosen playing days, {cfg.concurrency} at a time, without double-booking. Suggested times are clearly marked until confirmed.
        </p>
        <div className="row">
          <label>
            Starting
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={async () => setSugg((await api<{ suggestions: typeof sugg }>(`/api/tournaments/${d.tournament.id}/schedule/suggest`, { body: { from, weekdays: cfg.schedule.weekdays, start: cfg.schedule.start, end: cfg.schedule.end, onlyUnscheduled: true } })).suggestions)}>
            Suggest
          </button>
        </div>
        {sugg && (
          <div className="stack-sm" style={{ marginTop: '0.75rem' }}>
            {sugg.length === 0 && <p className="muted">Nothing left to schedule.</p>}
            {sugg.map((s) => {
              const m = d.matches.find((x) => x.id === s.matchId)!;
              return (
                <div key={s.matchId} className="row between small">
                  <span>
                    {byId.get(m.participant_a!)?.display_name} v {byId.get(m.participant_b!)?.display_name}
                  </span>
                  <span className="muted">{fmtDateTime(s.at)}</span>
                </div>
              );
            })}
            {sugg[0] && <p className="tiny muted">Assumptions: {sugg[0].assumptions}</p>}
            {sugg.length > 0 && (
              <div className="row">
                <button className="btn" onClick={async () => { await act(() => api(`/api/tournaments/${d.tournament.id}/schedule/apply`, { body: { items: sugg, confirmed: false } }), 'Suggested times applied'); setSugg(null); reload(); }}>
                  Apply as suggestions
                </button>
                <button className="btn primary" onClick={async () => { await act(() => api(`/api/tournaments/${d.tournament.id}/schedule/apply`, { body: { items: sugg, confirmed: true } }), 'Schedule confirmed — players notified'); setSugg(null); reload(); }}>
                  Apply and confirm
                </button>
              </div>
            )}
          </div>
        )}
      </section>
      <FixtureCalendar matches={d.matches} byId={byId} onChanged={reload} />
      <section className="plate">
        <SectionTitle as="h3">All matches</SectionTitle>
        <div className="mlist">
          {d.matches.map((m) => (
            <div key={m.id} className="row nowrap">
              <span style={{ width: 130 }} className="small muted">
                {m.round_label}
              </span>
              <div className="grow">
                <MatchCard m={m} byId={byId} />
              </div>
              <StatusBadge m={m} />
            </div>
          ))}
        </div>
      </section>
      <section className="plate">
        <SectionTitle as="h3">Add a manual fixture</SectionTitle>
        <div className="row">
          {(['a', 'b'] as const).map((k) => (
            <select key={k} value={manual[k]} onChange={(e) => setManual({ ...manual, [k]: e.target.value })} aria-label={`Player ${k.toUpperCase()}`} style={{ width: 'auto' }}>
              <option value="">Player…</option>
              {d.participants.filter((p) => p.status === 'active').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.display_name}
                </option>
              ))}
            </select>
          ))}
          <input type="text" value={manual.label} onChange={(e) => setManual({ ...manual, label: e.target.value })} aria-label="Label" style={{ width: 200 }} />
          <button className="btn" disabled={!manual.a || !manual.b} onClick={async () => { await act(() => api('/api/matches', { body: { tournamentId: d.tournament.id, stageId: d.stages[0].id, a: manual.a, b: manual.b, roundLabel: manual.label } }), 'Fixture added'); reload(); }}>
            Add fixture
          </button>
        </div>
        <p className="tiny muted">Use for tiebreak matches or custom pairings. Extra league fixtures count in the standings.</p>
      </section>
    </div>
  );
}

function StandingsTools({ d, reload }: TabProps) {
  const act = useAction();
  const [adj, setAdj] = useState({ participantId: '', points: 0, reason: '' });
  const [order, setOrder] = useState<string[]>(d.standings?.rows.map((r) => r.participantId) ?? []);
  const [reason, setReason] = useState('');
  const byId = new Map(d.participants.map((p) => [p.id, p]));
  const tied = d.standings?.rows.filter((r) => r.tied) ?? [];
  return (
    <div className="stack">
      <section className="plate">
        <SectionTitle as="h3">Award or remove points</SectionTitle>
        <div className="row">
          <select value={adj.participantId} onChange={(e) => setAdj({ ...adj, participantId: e.target.value })} aria-label="Player" style={{ width: 'auto' }}>
            <option value="">Player…</option>
            {d.participants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.display_name}
              </option>
            ))}
          </select>
          <input type="number" value={adj.points} onChange={(e) => setAdj({ ...adj, points: +e.target.value })} aria-label="Points (negative to deduct)" style={{ width: 100 }} />
          <input type="text" placeholder="Reason (required)" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} aria-label="Reason" style={{ width: 280 }} />
          <button className="btn" disabled={!adj.participantId || !adj.points || adj.reason.length < 3} onClick={async () => { await act(() => api(`/api/tournaments/${d.tournament.id}/adjustments`, { body: adj }), 'Adjustment recorded'); reload(); }}>
            Apply
          </button>
        </div>
        {d.adjustments.map((a) => (
          <div key={a.id} className="row small" style={{ marginTop: 6 }}>
            {a.display_name}: {a.points > 0 ? '+' : ''}
            {a.points} — {a.reason}
            <button className="btn sm ghost" onClick={async () => { await del(`/api/tournaments/${d.tournament.id}/adjustments/${a.id}`); reload(); }}>
              Remove
            </button>
          </div>
        ))}
      </section>
      <section className="plate">
        <SectionTitle as="h3">Administrator determination</SectionTitle>
        <p className="small muted">{tied.length ? `${tied.length} players are currently tied after all tiebreakers.` : 'No unresolved ties right now.'} This order is used only by the “Administrator determination” tiebreaker — i.e. only where everything else is level.</p>
        <OrderedList items={order} label="Determination order" onChange={setOrder} render={(id) => byId.get(id)?.display_name ?? id} />
        <div className="row" style={{ marginTop: 8 }}>
          <input type="text" placeholder="Reason (e.g. tiebreak match won)" value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: 320 }} aria-label="Reason" />
          <button className="btn" disabled={reason.length < 3} onClick={async () => { await act(() => api(`/api/tournaments/${d.tournament.id}/admin-order`, { body: { order, reason } }), 'Order saved'); reload(); }}>
            Save order
          </button>
        </div>
      </section>
    </div>
  );
}

function DiscordTab({ d, reload }: TabProps) {
  const [f, setF] = useState({ guildUrl: d.tournament.discord.guildUrl ?? '', announceWebhook: d.tournament.discord.announceWebhook ?? '', resultsWebhook: d.tournament.discord.resultsWebhook ?? '', rooms: d.tournament.discord.rooms.length ? d.tournament.discord.rooms : [{ name: 'Match Room 1', url: '' }, { name: 'Match Room 2', url: '' }, { name: 'Match Room 3', url: '' }] });
  const act = useAction();
  return (
    <div className="stack">
    <DiscordPostPanel d={d} />
    <section className="plate stack">
      <SectionTitle as="h3">Discord</SectionTitle>
      <p className="small muted">
        Webhooks post announcements and results into your channels (Server settings → Integrations → Webhooks → New webhook → Copy URL). Voice room links let players jump straight into their match room. Interactive bot commands (/standings, /ready…) are not implemented yet; webhooks and links work without a bot.
      </p>
      <div className="field">
        <label htmlFor="gu">Server invite / channel link</label>
        <input id="gu" type="url" value={f.guildUrl} onChange={(e) => setF({ ...f, guildUrl: e.target.value })} placeholder="https://discord.gg/…" />
      </div>
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor="aw">Announcements webhook</label>
          <input id="aw" type="url" value={f.announceWebhook} onChange={(e) => setF({ ...f, announceWebhook: e.target.value })} placeholder="https://discord.com/api/webhooks/…" />
          <button className="btn sm" style={{ marginTop: 6 }} onClick={() => act(() => api('/api/admin/discord/test', { body: { tournamentId: d.tournament.id, which: 'announceWebhook' } }), 'Test message sent')}>
            Send test
          </button>
        </div>
        <div className="field">
          <label htmlFor="rw">Results webhook (optional)</label>
          <input id="rw" type="url" value={f.resultsWebhook} onChange={(e) => setF({ ...f, resultsWebhook: e.target.value })} />
          <button className="btn sm" style={{ marginTop: 6 }} onClick={() => act(() => api('/api/admin/discord/test', { body: { tournamentId: d.tournament.id, which: 'resultsWebhook' } }), 'Test message sent')}>
            Send test
          </button>
        </div>
      </div>
      <label>Match rooms (voice channels)</label>
      {f.rooms.map((r, i) => (
        <div key={i} className="row nowrap">
          <input type="text" value={r.name} aria-label="Room name" onChange={(e) => setF({ ...f, rooms: f.rooms.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} style={{ width: 200 }} />
          <input type="url" value={r.url ?? ''} aria-label="Voice channel link" placeholder="https://discord.com/channels/…" onChange={(e) => setF({ ...f, rooms: f.rooms.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} />
          <button className="btn sm ghost" onClick={() => setF({ ...f, rooms: f.rooms.filter((_, j) => j !== i) })} aria-label="Remove room">
            ✕
          </button>
        </div>
      ))}
      <div className="row">
        <button className="btn sm" onClick={() => setF({ ...f, rooms: [...f.rooms, { name: `Match Room ${f.rooms.length + 1}`, url: '' }] })}>
          Add room
        </button>
        <button className="btn primary" onClick={async () => { if (await act(() => put(`/api/tournaments/${d.tournament.id}`, { discord: f }), 'Discord settings saved')) reload(); }}>
          Save
        </button>
      </div>
    </section>
    </div>
  );
}

function BrandingTab({ d, reload }: TabProps) {
  const act = useAction();
  const [picker, setPicker] = useState(false);
  const [meta, setMeta] = useState({ name: d.tournament.name, description: d.tournament.description ?? '', visibility: d.tournament.visibility, gameVersion: d.tournament.gameVersion ?? '' });
  return (
    <div className="stack">
      <section className="plate">
        <SectionTitle as="h3">Details</SectionTitle>
        <div className="grid grid-2">
          <div className="field">
            <label htmlFor="tn">Name</label>
            <input id="tn" type="text" value={meta.name} onChange={(e) => setMeta({ ...meta, name: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="gv">Game version / patch</label>
            <input id="gv" type="text" value={meta.gameVersion} onChange={(e) => setMeta({ ...meta, gameVersion: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="tv">Visibility</label>
            <select id="tv" value={meta.visibility} onChange={(e) => setMeta({ ...meta, visibility: e.target.value })}>
              <option value="community">Community members only</option>
              <option value="public">Public (when the site allows public viewing)</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="td">Description</label>
          <textarea id="td" value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} />
        </div>
        <div className="row">
          {d.tournament.heroMediaId && <img src={mediaUrl(d.tournament.heroMediaId, 'thumb')!} alt="" style={{ width: 160 }} />}
          <button className="btn" onClick={() => setPicker(true)}>
            Hero image from library
          </button>
          {d.tournament.heroMediaId && (
            <button className="btn ghost" onClick={async () => { await put(`/api/tournaments/${d.tournament.id}`, { heroMediaId: null }); reload(); }}>
              Use theme artwork instead
            </button>
          )}
          <button className="btn primary" onClick={async () => { if (await act(() => put(`/api/tournaments/${d.tournament.id}`, { name: meta.name, description: meta.description, visibility: meta.visibility, gameVersion: meta.gameVersion || null }), 'Saved')) reload(); }}>
            Save details
          </button>
        </div>
      </section>
      <ThemeEditor level="tournament" initial={d.tournament.theme} inheritFrom={d.game?.theme} onSave={async (theme) => { await put(`/api/tournaments/${d.tournament.id}`, { theme }); reload(); }} />
      {picker && <MediaPicker onPick={async (r) => { setPicker(false); if (r.startsWith('media:')) await put(`/api/tournaments/${d.tournament.id}`, { heroMediaId: r.slice(6) }); else await put(`/api/tournaments/${d.tournament.id}`, { heroMediaId: null, theme: { ...d.tournament.theme, heroArt: r } }); reload(); }} onClose={() => setPicker(false)} />}
    </div>
  );
}

function DataTab({ d, reload }: TabProps) {
  const snaps = useApi<{ snapshots: { id: string; reason: string; created_at: string }[] }>(`/api/tournaments/${d.tournament.id}/snapshots`);
  const nav = useNavigate();
  const act = useAction();
  const { reloadTournaments } = useApp();
  const [restore, setRestore] = useState<string | null>(null);
  const [dup, setDup] = useState({ name: `${d.tournament.name} II`, participants: true, rules: true, branding: true, discord: true });
  const [importText, setImportText] = useState('');
  const [importPreview, setImportPreview] = useState<{ name: string; matches: number; participants: number; unmatchedPlayers: string[]; gameFound: boolean } | null>(null);
  return (
    <div className="stack">
      <section className="plate">
        <SectionTitle as="h3">Export</SectionTitle>
        <div className="row">
          <a className="btn" href={`/api/tournaments/${d.tournament.id}/export/json`}>
            Full tournament (JSON)
          </a>
          <a className="btn" href={`/api/tournaments/${d.tournament.id}/export/standings.csv`}>
            Standings CSV
          </a>
          <a className="btn" href={`/api/tournaments/${d.tournament.id}/export/fixtures.csv`}>
            Fixtures CSV
          </a>
          <a className="btn" href={`/api/tournaments/${d.tournament.id}/export/results.csv`}>
            Results CSV
          </a>
        </div>
      </section>
      <section className="plate">
        <SectionTitle as="h3" right={<button className="btn sm" onClick={async () => { await api(`/api/tournaments/${d.tournament.id}/snapshots`, { body: {} }); snaps.reload(); }}>Take snapshot now</button>}>Snapshots</SectionTitle>
        <p className="small muted">Taken automatically before resets, withdrawals and restores. Restoring replaces matches, stages and adjustments with the snapshot; it never re-sends old notifications.</p>
        {snaps.data?.snapshots.map((s) => (
          <div key={s.id} className="row between small" style={{ padding: '0.3rem 0', borderBottom: '1px solid var(--line-soft)' }}>
            <span>
              {fmtDateTime(s.created_at)} — {s.reason}
            </span>
            <button className="btn sm" onClick={() => setRestore(s.id)}>
              Restore
            </button>
          </div>
        ))}
      </section>
      <section className="plate">
        <SectionTitle as="h3">Duplicate</SectionTitle>
        <div className="row">
          <input type="text" value={dup.name} onChange={(e) => setDup({ ...dup, name: e.target.value })} aria-label="New name" style={{ width: 280 }} />
          {(['participants', 'rules', 'branding', 'discord'] as const).map((k) => (
            <label key={k} className="check">
              <input type="checkbox" checked={dup[k]} onChange={(e) => setDup({ ...dup, [k]: e.target.checked })} /> {k}
            </label>
          ))}
        </div>
        <p className="tiny muted">Results, completed matches and pending notifications are never copied.</p>
        <div className="row">
          <button className="btn" onClick={async () => { const r = await api<{ tournament: { id: string } }>(`/api/tournaments/${d.tournament.id}/duplicate`, { body: { name: dup.name, copy: dup } }); reloadTournaments(); nav(`/admin/tournaments/${r.tournament.id}`); }}>
            Duplicate
          </button>
          <button className="btn" onClick={async () => { const r = await api<{ tournament: { id: string } }>(`/api/tournaments/${d.tournament.id}/duplicate`, { body: { name: `${d.tournament.name} (sandbox)`, copy: { participants: true, rules: true }, sandbox: true } }); reloadTournaments(); nav(`/admin/tournaments/${r.tournament.id}`); }}>
            Copy into sandbox (simulate)
          </button>
          {d.tournament.isSandbox && (
            <button className="btn danger" onClick={async () => { if (await act(() => del(`/api/tournaments/${d.tournament.id}`), 'Sandbox discarded')) { reloadTournaments(); nav('/admin/tournaments'); } }}>
              Discard sandbox
            </button>
          )}
        </div>
      </section>
      <section className="plate">
        <SectionTitle as="h3">Import a tournament export</SectionTitle>
        <textarea value={importText} onChange={(e) => setImportText(e.target.value)} placeholder="Paste exported JSON here" aria-label="Tournament JSON" />
        <div className="row" style={{ marginTop: 6 }}>
          <button className="btn" onClick={async () => { try { setImportPreview((await api<{ preview: typeof importPreview }>('/api/tournaments/import', { body: { data: JSON.parse(importText), preview: true } })).preview); } catch (e) { alert((e as Error).message); } }}>
            Preview import
          </button>
          {importPreview && (
            <button className="btn primary" disabled={!importPreview.gameFound || importPreview.unmatchedPlayers.length > 0} onClick={async () => { const r = await api<{ id: string }>('/api/tournaments/import', { body: { data: JSON.parse(importText), preview: false } }); reloadTournaments(); nav(`/admin/tournaments/${r.id}`); }}>
              Import as a new tournament
            </button>
          )}
        </div>
        {importPreview && (
          <div className="notice small" style={{ marginTop: 8 }}>
            {importPreview.name}: {importPreview.participants} participants, {importPreview.matches} matches. {importPreview.gameFound ? '' : 'Game not found here. '}
            {importPreview.unmatchedPlayers.length ? `Create these players first: ${importPreview.unmatchedPlayers.join(', ')}` : 'All players matched.'}
          </div>
        )}
      </section>
      {restore && <Confirm title="Restore this snapshot?" danger body="Current matches, stages and point adjustments are replaced by the snapshot (the current state is snapshotted first)." confirmText="Restore" onConfirm={async () => { await api(`/api/tournaments/${d.tournament.id}/snapshots/${restore}/restore`, { body: {} }); reload(); }} onClose={() => setRestore(null)} />}
    </div>
  );
}

/** Shows exactly who will play whom before (re)generating league fixtures. */
function GenerateDialog({ d, onClose, onDone }: { d: TournamentDetail; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const league = d.stages.find((s) => s.type === 'round_robin');
  const lm = d.matches.filter((m) => m.stage_id === league?.id);
  const kept = lm.filter((m) => m.status === 'completed' || m.status === 'in_progress');
  const unplayed = lm.length - kept.length;
  const teamEvent = d.tournament.config.teamSize > 1;
  const active = d.participants.filter((p) => p.status === 'active');
  const solo = teamEvent ? active.filter((p) => !p.members?.length) : [];
  const enc = (league?.config as { encounters?: number } | undefined)?.encounters ?? 1;
  const byId = new Map(active.map((p) => [p.id, p]));
  // Every pairing the league needs; the ones already played are kept, the rest are (re)created.
  const pairs: [string, string][] = [];
  for (let e = 0; e < enc; e++) for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) pairs.push([active[i].id, active[j].id]);
  const left = new Map<string, number>();
  for (const m of kept) {
    const k = [m.participant_a, m.participant_b].sort().join('|');
    left.set(k, (left.get(k) ?? 0) + 1);
  }
  const fresh = pairs.filter(([a, b]) => {
    const k = [a, b].sort().join('|');
    const n = left.get(k) ?? 0;
    if (n > 0) {
      left.set(k, n - 1);
      return false;
    }
    return true;
  });
  const go = async () => {
    setBusy(true);
    try {
      const r = await api<{ created: number; preserved: number }>(`/api/tournaments/${d.tournament.id}/generate-league`, { body: {} });
      toast(`Created ${r.created} fixtures; kept ${r.preserved} played`);
      onDone();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const who = (p: TournamentDetail['participants'][number] | undefined) => (
    <span className="who">
      <PartAvatar p={p} size={32} />
      <span>
        {p?.display_name}
        {p?.members && <span className="tiny muted" style={{ display: 'block' }}>{p.members.map((m) => m.display_name).join(' & ')}</span>}
      </span>
    </span>
  );
  return (
    <Modal title={lm.length ? 'Regenerate fixtures' : 'Generate fixtures'} onClose={onClose} wide>
      <div className="stack">
        {solo.length > 0 && (
          <div className="notice bad">
            <strong>Not ready:</strong> {solo.map((p) => p.display_name).join(', ')} {solo.length === 1 ? 'is' : 'are'} not in a team. Pair everyone on the Participants tab first.
          </div>
        )}
        <div>
          <h3 className="ui small muted">{teamEvent ? `Teams (${active.length})` : `Entrants (${active.length})`}</h3>
          <div className="grid grid-3">
            {active.map((p) => (
              <div key={p.id} className="plate tight">{who(p)}</div>
            ))}
          </div>
        </div>
        <div>
          <h3 className="ui small muted">
            {fresh.length} fixture{fresh.length === 1 ? '' : 's'} will be created{kept.length ? `; ${kept.length} played kept` : ''}
            {unplayed ? `; ${unplayed} current unplayed fixture${unplayed === 1 ? '' : 's'} replaced (booked times are lost)` : ''}
          </h3>
          <div className="stack-sm" style={{ maxHeight: 340, overflow: 'auto' }}>
            {fresh.map(([a, b], i) => (
              <div key={i} className="row" style={{ gap: 12 }}>
                <span style={{ flex: 1 }}>{who(byId.get(a))}</span>
                <span className="muted">vs</span>
                <span style={{ flex: 1 }}>{who(byId.get(b))}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="row">
          <button className="btn primary" disabled={busy || solo.length > 0 || active.length < 2} onClick={go}>
            {busy ? 'Working…' : lm.length ? 'Regenerate' : 'Generate'}
          </button>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}
