import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { useApp } from '../../lib/app';
import { artUrl, mergeTheme } from '../../lib/theme';
import { heroArt } from '../tournamentShared';
import { SectionTitle, Sigil } from '../../components/ui';
import { boardCardSpec, cardContext, resultCardSpec } from '../../lib/cardContext';
import { mediaUrl } from '../../lib/api';
import { canvasToPng, drawCard, PLAYER_PALETTE, svgToDataUrl, type CardFaction, type CardGroup, type CardSide, type CardSpec, type CardTile } from '../../lib/discordCard';
import type { Match, Participant, TournamentDetail } from '../../lib/types';

type Kind = 'match' | 'fixtures' | 'results' | 'standings' | 'playoffs';
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];
const roman = (n: number) => ROMAN[n - 1] ?? String(n);
const KINDS: { k: Kind; label: string; hint: string }[] = [
  { k: 'match', label: 'Single result', hint: 'One battle, big: portraits, factions, the updated board and table' },
  { k: 'fixtures', label: 'Fixtures', hint: 'Who plays whom, by round' },
  { k: 'results', label: 'Results', hint: 'Winners highlighted, with standings' },
  { k: 'standings', label: 'Standings', hint: 'The league table on its own' },
  { k: 'playoffs', label: 'Playoffs', hint: 'The knockout bracket' },
];

interface Options {
  kind: Kind;
  rounds: number[];
  roster: boolean;
  standings: boolean;
  times: boolean;
  title: string;
  subtitle: string;
  stamp: string;
  stampSmall: string;
  footerLeft: string;
  footerRight: string;
  message: string;
  channel: 'announceWebhook' | 'resultsWebhook';
  /** Open-pool leagues: which fixtures to show, and how many recent results. */
  showPlayed: boolean;
  showOpen: boolean;
  recent: number;
  matchId: string;
}

const played = (m: Match) => m.status === 'completed';

function resultOf(m: Match): CardTile['result'] {
  if (!played(m) || !m.outcome) return null;
  const o = m.outcome;
  if (o === 'abandoned') return { winner: null, centre: '—', note: 'Abandoned' };
  const winner: 'a' | 'b' | 'draw' = o === 'draw' ? 'draw' : o.startsWith('a_') ? 'a' : 'b';
  const forfeit = o.includes('forfeit');
  let centre: string;
  if (m.best_of > 1 && m.games_a != null && m.games_b != null) centre = `${m.games_a} – ${m.games_b}`;
  else if (m.score_a != null && m.score_b != null) centre = `${m.score_a} – ${m.score_b}`;
  else centre = winner === 'draw' ? 'DRAW' : winner === 'a' ? (forfeit ? 'W – FF' : 'W – L') : forfeit ? 'FF – W' : 'L – W';
  return { winner, centre, note: forfeit ? 'Won by forfeit' : undefined };
}

export function DiscordPostPanel({ d }: { d: TournamentDetail }) {
  const { site, toast } = useApp();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [busy, setBusy] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const cfg = d.tournament.config;
  const tz = cfg.schedule.timezone;

  const leagueStage = d.stages.find((s) => s.type === 'round_robin');
  const bracketStage = d.stages.find((s) => s.type === 'bracket');
  const league = useMemo(() => d.matches.filter((m) => m.stage_id === leagueStage?.id && m.status !== 'cancelled'), [d.matches, leagueStage]);
  const playoffs = useMemo(() => d.matches.filter((m) => m.stage_id === bracketStage?.id), [d.matches, bracketStage]);
  const roundNos = useMemo(() => [...new Set(league.map((m) => m.round))].sort((a, b) => a - b), [league]);
  const flat = !!(leagueStage?.config as { flat?: boolean } | undefined)?.flat;

  // Faction emblems: uploaded icons, or the built-in sigils rendered off-screen and turned into images.
  const sigilBox = useRef<HTMLDivElement>(null);
  const [sigils, setSigils] = useState<Record<string, string>>({});
  const sigilKeys = useMemo(() => [...new Set([...d.participants, ...d.participants.flatMap((p) => (p.members ?? []) as unknown as Participant[])].filter((p) => p.faction_name && !p.faction_icon_media_id).map((p) => `${p.faction_preset ?? ''}|${p.faction_colour ?? '#c9a24a'}`))], [d.participants]);
  useEffect(() => {
    const out: Record<string, string> = {};
    sigilBox.current?.querySelectorAll<HTMLElement>('[data-k]').forEach((el) => {
      const svg = el.querySelector('svg');
      if (svg) out[el.dataset.k!] = svgToDataUrl(svg);
    });
    setSigils(out);
  }, [sigilKeys]);
  const total = league.length;
  const done = league.filter(played).length;

  const colourOf = useMemo(() => {
    const active = d.participants.filter((p) => p.status !== 'removed').sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99));
    const map = new Map<string, string>();
    active.forEach((p, i) => map.set(p.id, p.faction_colour || PLAYER_PALETTE[i % PLAYER_PALETTE.length]));
    return map;
  }, [d.participants]);
  const byId = useMemo(() => new Map<string, Participant>(d.participants.map((p) => [p.id, p])), [d.participants]);
  const factionOf = (p: Participant | undefined): CardFaction | null =>
    p?.faction_name
      ? { name: p.faction_name, colour: p.faction_colour ?? '#c9a24a', icon: p.faction_icon_media_id ? mediaUrl(p.faction_icon_media_id, 'thumb') : sigils[`${p.faction_preset ?? ''}|${p.faction_colour ?? '#c9a24a'}`] ?? null }
      : null;
  const membersOf = (p: Participant | undefined) =>
    p?.members?.map((m, i) => ({ name: m.display_name, colour: m.faction_colour ?? PLAYER_PALETTE[i], avatar: m.avatar_media_id ? mediaUrl(m.avatar_media_id, 'medium') : null })) ?? null;
  const avatarOf = (p: Participant | undefined) => (p?.avatar_media_id ? mediaUrl(p.avatar_media_id, 'medium') : null);
  const side = (id: string | null): CardSide => {
    const p = id ? byId.get(id) : undefined;
    return { name: id ? p?.display_name ?? '?' : 'TBD', colour: id ? colourOf.get(id) ?? '#888' : '#555', avatar: avatarOf(p), faction: factionOf(p), members: membersOf(p) };
  };

  const tzLabel = tz === 'Europe/London' ? 'UK' : tz.split('/').pop()!.replace(/_/g, ' ');
  const when = (iso: string | null) =>
    iso ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : null;

  const formatLine = (() => {
    const b = bracketStage?.config as { format?: string } | undefined;
    if (b?.format === 'wildcard_six') return d.participants.filter((p) => p.status === 'active').length <= 6 ? 'League sets the seeds → *1v6 · 2v5 · 3v4* → Semis → *Final*' : 'Top 6 → *1v6 · 2v5 · 3v4* → Semis → *Final*';
    if (b?.format === 'top_two_bye') return 'Top 2 skip ahead → *Qualifiers* → Semis → *Final*';
    if (b?.format === 'single_elimination') {
      const q = (bracketStage?.config as { qualifiers?: number }).qualifiers ?? 2;
      if (!leagueStage) return "Knockout · *lose and you're out*";
      return q === 2 ? 'Top 2 → *the Final*' : q === 4 ? 'Top 4 → *Semi-finals* → *Final*' : `Top ${q} → *Quarter-finals* → Semis → *Final*`;
    }
    if (!bracketStage) return 'Top of the table is *champion*';
    return site?.theme.siteName ?? '';
  })();

  const allPlayed = [...league, ...playoffs].filter((m) => played(m) && m.participant_a && m.participant_b).sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''));
  const lastPlayed = allPlayed[0];
  const defaults = (kind: Kind): Options => {
    const latestPlayed = Math.max(0, ...league.filter(played).map((m) => m.round));
    const unplayedRounds = roundNos.filter((r) => league.some((m) => m.round === r && !played(m)));
    const base = {
      kind,
      times: true,
      title: d.tournament.name,
      stamp: '',
      stampSmall: '',
      footerLeft: `Battles *${cfg.schedule.start}–${cfg.schedule.end} ${tzLabel}* · or earlier by agreement`,
      footerRight: formatLine,
      message: '',
      channel: 'announceWebhook' as const,
      showPlayed: true,
      showOpen: true,
      recent: 0,
      matchId: lastPlayed?.id ?? '',
    };
    switch (kind) {
      case 'match':
        return { ...base, rounds: [], roster: false, standings: true, subtitle: '', channel: d.tournament.discord.resultsWebhook ? 'resultsWebhook' : 'announceWebhook' };
      case 'fixtures': {
        if (flat) return { ...base, rounds: roundNos, roster: true, standings: false, subtitle: `Open league · ${total} battles · play any fixture whenever you're both free` };
        const rounds = unplayedRounds.length ? unplayedRounds : roundNos;
        return { ...base, rounds, roster: true, standings: false, subtitle: `League fixtures · ${rounds.length === roundNos.length ? `${total} battles · ${roundNos.length} rounds` : rounds.length === 1 ? `Round ${roman(rounds[0])}` : `Rounds ${roman(rounds[0])}–${roman(rounds[rounds.length - 1])}`}` };
      }
      case 'results': {
        if (flat)
          return { ...base, rounds: roundNos, roster: false, standings: true, showOpen: false, recent: done > 6 ? 6 : 0, subtitle: `Latest results · ${done} of ${total} battles fought`, stamp: 'Results', channel: d.tournament.discord.resultsWebhook ? 'resultsWebhook' : 'announceWebhook' };
        const r = latestPlayed || roundNos[0] || 1;
        return { ...base, rounds: [r], roster: false, standings: true, subtitle: `Round ${roman(r)} results · ${done} of ${total} battles fought`, stamp: 'Results', channel: d.tournament.discord.resultsWebhook ? 'resultsWebhook' : 'announceWebhook' };
      }
      case 'standings':
        return { ...base, rounds: [], roster: false, standings: true, subtitle: `League standings · after ${done} of ${total} battles`, channel: d.tournament.discord.resultsWebhook ? 'resultsWebhook' : 'announceWebhook' };
      case 'playoffs':
        return { ...base, rounds: [], roster: false, standings: false, subtitle: 'Playoffs · the road to the Final', stamp: 'Playoffs' };
    }
  };
  const [o, setO] = useState<Options>(() => defaults(lastPlayed ? 'match' : 'fixtures'));
  const set = (p: Partial<Options>) => setO((x) => ({ ...x, ...p }));

  const spec: CardSpec = useMemo(() => {
    if (o.kind === 'match') {
      const r = resultCardSpec(cardContext(d, site, sigils), o.matchId);
      if (r) return { ...r, title: o.title || r.title, subtitle: o.subtitle || r.subtitle, footerLeft: o.footerLeft, footerRight: o.footerRight };
    }
    const theme = mergeTheme(site?.theme, d.game?.theme, d.tournament.theme);
    const groups: CardGroup[] = [];
    const tileOf = (m: Match): CardTile => ({
      label: m.room ?? undefined,
      a: side(m.participant_a),
      b: side(m.participant_b),
      result: resultOf(m),
      when: o.times && !played(m) ? when(m.scheduled_at) : null,
    });
    if (flat && (o.kind === 'fixtures' || o.kind === 'results')) {
      const fought = league.filter(played).sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''));
      const shown = o.recent ? fought.slice(0, o.recent) : fought;
      const open = league.filter((m) => !played(m)).sort((a, b) => (a.scheduled_at ?? '9').localeCompare(b.scheduled_at ?? '9') || a.round - b.round || a.sequence - b.sequence);
      if (o.showPlayed && shown.length) groups.push({ caption: o.recent && o.recent < fought.length ? 'Latest' : 'Fought', big: String(shown.length), tiles: shown.map(tileOf) });
      if (o.showOpen && open.length) groups.push({ caption: 'To play', big: String(open.length), tiles: open.map(tileOf) });
    } else if (o.kind === 'fixtures' || o.kind === 'results') {
      for (const r of o.rounds) {
        const ms = league.filter((m) => m.round === r).sort((a, b) => a.sequence - b.sequence);
        if (!ms.length) continue;
        groups.push({
          caption: 'Round',
          big: roman(r),
          tiles: ms.map(tileOf),
        });
      }
    }
    if (o.kind === 'playoffs') {
      const rs = [...new Set(playoffs.map((m) => m.round))].sort((a, b) => a - b);
      for (const r of rs) {
        const ms = playoffs.filter((m) => m.round === r).sort((a, b) => a.sequence - b.sequence);
        const l = (ms[0]?.round_label ?? '').toLowerCase();
        const big = l.includes('quarter') ? 'QF' : l.includes('semi') ? 'SF' : l.includes('qualif') ? 'Q' : l.includes('final') ? 'F' : roman(r);
        groups.push({
          caption: big === 'F' ? 'Final' : 'Playoffs',
          big,
          tiles: ms.map((m) => ({ label: m.round_label ?? undefined, a: side(m.participant_a), b: side(m.participant_b), result: resultOf(m), when: o.times && !played(m) ? when(m.scheduled_at) : null })),
        });
      }
    }
    const showStandings = (o.kind === 'standings' || o.standings) && d.standings?.rows.length;
    return {
      kicker: `${d.game?.name ?? ''}${d.game?.name ? ' · ' : ''}${theme.siteName}`,
      title: o.title || d.tournament.name,
      subtitle: o.subtitle,
      stamp: o.stamp ? { big: o.stamp, small: o.stampSmall || undefined } : null,
      roster: o.roster
        ? d.participants
            .filter((p) => p.status === 'active')
            .sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99))
            .map((p, i) => ({ seed: p.seed ?? i + 1, name: p.display_name, colour: colourOf.get(p.id)!, avatar: avatarOf(p), faction: factionOf(p), members: membersOf(p) }))
        : null,
      groups,
      standings: showStandings
        ? {
            title: o.kind === 'standings' ? 'League table' : 'Standings',
            qualifyCount: d.standings!.qualifyCount < d.standings!.rows.length ? d.standings!.qualifyCount : 0,
            rows: d.standings!.rows.map((r) => ({ pos: r.position, name: byId.get(r.participantId)?.display_name ?? '?', avatar: avatarOf(byId.get(r.participantId)), faction: factionOf(byId.get(r.participantId)), members: membersOf(byId.get(r.participantId)), colour: colourOf.get(r.participantId) ?? '#888', played: r.played, won: r.wins, drawn: r.draws, lost: r.losses, points: r.points, diff: r.scoreDiff, form: r.form, tied: r.tied })),
          }
        : null,
      footerLeft: o.footerLeft,
      footerRight: o.footerRight,
      colours: { primary: theme.primary, accent: theme.accent, bg: theme.bg, surface: theme.surface, text: theme.text, muted: theme.textMuted },
      heroArt: heroArt(d, site?.theme.heroArt),
      logo: artUrl(theme.logo),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o, d, site, sigils]);

  const canvas2 = useRef<HTMLCanvasElement>(null);
  const boardSpec = useMemo(() => (o.kind === 'match' ? boardCardSpec(cardContext(d, site, sigils), { standings: o.standings }) : null), [o.kind, o.standings, d, site, sigils]);
  useEffect(() => {
    if (!boardSpec || !canvas2.current) return;
    const t = setTimeout(() => void drawCard(canvas2.current!, { ...boardSpec, footerLeft: o.footerLeft, footerRight: o.footerRight }), 200);
    return () => clearTimeout(t);
  }, [boardSpec, o.footerLeft, o.footerRight]);
  useEffect(() => {
    if (!canvas.current) return;
    let cancelled = false;
    setDrawing(true);
    const t = setTimeout(() => {
      drawCard(canvas.current!, spec).finally(() => !cancelled && setDrawing(false));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [spec]);

  const empty = spec.groups.length === 0 && !spec.standings && !spec.hero;
  const hooks = d.tournament.discord;
  const noHook = !hooks.announceWebhook && !hooks.resultsWebhook;

  const download = async () => {
    const blob = await canvasToPng(canvas.current!);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${d.tournament.slug}-${o.kind}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  const post = async () => {
    if (!window.confirm(`Post this ${o.kind} card to the ${o.channel === 'resultsWebhook' ? 'results' : 'announcements'} channel on Discord?`)) return;
    setBusy(true);
    try {
      const blob = await canvasToPng(canvas.current!);
      const fd = new FormData();
      fd.append('image', blob, 'card.png');
      if (o.kind === 'match' && canvas2.current) fd.append('board', await canvasToPng(canvas2.current), 'board.png');
      const page = { match: `/fixtures`, fixtures: '/fixtures', results: '/fixtures', standings: '/standings', playoffs: '/playoffs' }[o.kind];
      fd.append('meta', JSON.stringify({ tournamentId: d.tournament.id, channel: o.channel, title: `${o.title || d.tournament.name} — ${KINDS.find((k) => k.k === o.kind)!.label}`, message: o.message, url: page }));
      const res = await fetch('/api/admin/discord/card', { method: 'POST', body: fd, credentials: 'same-origin' });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.message ?? `Failed (${res.status})`);
      toast('Posted to Discord');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="plate stack">
      <SectionTitle as="h3">Post a picture to Discord</SectionTitle>
      <div ref={sigilBox} aria-hidden style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
        {sigilKeys.map((k) => {
          const [preset, colour] = k.split('|');
          return (
            <span key={k} data-k={k}>
              <Sigil preset={preset || null} colour={colour} size={96} />
            </span>
          );
        })}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Makes a picture card of the fixtures, results or table in the tournament's style, and posts it to your Discord channel. Check the preview, then post. You can also download it.
      </p>
      <div className="row" role="radiogroup" aria-label="What to post">
        {KINDS.map((k) => (
          <button key={k.k} role="radio" aria-checked={o.kind === k.k} className={`btn sm ${o.kind === k.k ? 'primary' : ''}`} title={k.hint} onClick={() => setO(defaults(k.k))} disabled={(k.k === 'playoffs' && !playoffs.length) || (k.k === 'match' && !lastPlayed)}>
            {k.label}
          </button>
        ))}
      </div>
      {o.kind === 'match' && (
        <div className="field">
          <label htmlFor="dp-m">Battle</label>
          <select id="dp-m" value={o.matchId} onChange={(e) => set({ matchId: e.target.value })}>
            {allPlayed.map((m) => (
              <option key={m.id} value={m.id}>
                {byId.get(m.participant_a!)?.display_name} vs {byId.get(m.participant_b!)?.display_name} · {resultOf(m)?.winner === 'draw' ? 'draw' : `${byId.get((resultOf(m)?.winner === 'a' ? m.participant_a : m.participant_b)!)?.display_name ?? '—'} won`}
              </option>
            ))}
          </select>
          <div className="hint">Players' own results are posted like this automatically when they report them.</div>
        </div>
      )}

      {flat && (o.kind === 'fixtures' || o.kind === 'results') && (
        <div className="row">
          <label className="check">
            <input type="checkbox" checked={o.showPlayed} onChange={(e) => set({ showPlayed: e.target.checked })} /> Played matches ({done})
          </label>
          <label className="check">
            <input type="checkbox" checked={o.showOpen} onChange={(e) => set({ showOpen: e.target.checked })} /> Still to play ({total - done})
          </label>
          <label className="check">
            Show
            <select value={o.recent} onChange={(e) => set({ recent: +e.target.value })} style={{ width: 'auto', marginLeft: 6 }} disabled={!o.showPlayed}>
              <option value={0}>all results</option>
              <option value={3}>latest 3 results</option>
              <option value={6}>latest 6 results</option>
              <option value={9}>latest 9 results</option>
            </select>
          </label>
        </div>
      )}
      {!flat && (o.kind === 'fixtures' || o.kind === 'results') && (
        <div className="field">
          <label>Rounds</label>
          <div className="row">
            {roundNos.map((r) => {
              const allDone = league.filter((m) => m.round === r).every(played);
              const any = league.some((m) => m.round === r && played(m));
              return (
                <label key={r} className="check" title={allDone ? 'All played' : any ? 'Partly played' : 'Not started'}>
                  <input type="checkbox" checked={o.rounds.includes(r)} onChange={(e) => set({ rounds: e.target.checked ? [...o.rounds, r].sort((a, b) => a - b) : o.rounds.filter((x) => x !== r) })} />
                  Round {roman(r)} {allDone ? '✓' : any ? '◐' : ''}
                </label>
              );
            })}
            <button className="btn sm ghost" onClick={() => set({ rounds: roundNos })}>All</button>
            <button className="btn sm ghost" onClick={() => set({ rounds: roundNos.filter((r) => league.some((m) => m.round === r && !played(m))) })}>Unplayed</button>
          </div>
        </div>
      )}

      <div className="row">
        {o.kind !== 'standings' && (
          <label className="check">
            <input type="checkbox" checked={o.roster} onChange={(e) => set({ roster: e.target.checked })} /> Player line-up
          </label>
        )}
        {o.kind !== 'standings' && (
          <label className="check">
            <input type="checkbox" checked={o.standings} onChange={(e) => set({ standings: e.target.checked })} disabled={!d.standings?.rows.length} /> Standings table
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={o.times} onChange={(e) => set({ times: e.target.checked })} /> Show booked match times
        </label>
      </div>

      <div className="grid grid-2">
        <div className="field">
          <label htmlFor="dp-title">Title</label>
          <input id="dp-title" value={o.title} maxLength={60} onChange={(e) => set({ title: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="dp-sub">Subtitle</label>
          <input id="dp-sub" value={o.subtitle} maxLength={90} onChange={(e) => set({ subtitle: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="dp-stamp">Stamp (optional)</label>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input id="dp-stamp" value={o.stamp} maxLength={18} placeholder="e.g. Roster full" onChange={(e) => set({ stamp: e.target.value })} />
            <input aria-label="Stamp small text" value={o.stampSmall} maxLength={14} placeholder="e.g. 6 / 6" onChange={(e) => set({ stampSmall: e.target.value })} style={{ width: 110 }} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="dp-ch">Channel</label>
          <select id="dp-ch" value={o.channel} onChange={(e) => set({ channel: e.target.value as Options['channel'] })}>
            <option value="announceWebhook">Announcements{hooks.announceWebhook ? '' : ' (not set up)'}</option>
            <option value="resultsWebhook">Results{hooks.resultsWebhook ? '' : ' (uses announcements)'}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="dp-fl">Footer left</label>
          <input id="dp-fl" value={o.footerLeft} maxLength={80} onChange={(e) => set({ footerLeft: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="dp-fr">Footer right</label>
          <input id="dp-fr" value={o.footerRight} maxLength={80} onChange={(e) => set({ footerRight: e.target.value })} />
          <div className="hint">Wrap words in *stars* to highlight them in gold.</div>
        </div>
      </div>
      <div className="field">
        <label htmlFor="dp-msg">Message above the picture (optional)</label>
        <textarea id="dp-msg" value={o.message} maxLength={1500} rows={2} placeholder="e.g. Round II is in the books! Round III kicks off this week." onChange={(e) => set({ message: e.target.value })} />
        <div className="hint">@everyone and @here are switched off so nobody is pinged by accident.</div>
      </div>

      <div style={{ position: 'relative', border: '1px solid var(--line, #333)', background: '#000', lineHeight: 0 }}>
        <canvas ref={canvas} style={{ width: '100%', height: 'auto', opacity: drawing ? 0.6 : 1, transition: 'opacity .15s' }} aria-label="Preview of the picture" />
        {empty && (
          <div className="notice" style={{ position: 'absolute', inset: 'auto 1rem 1rem', lineHeight: 1.4 }}>
            Nothing to show: choose at least one round, or turn on the standings table.
          </div>
        )}
      </div>
      {o.kind === 'match' && (
        <>
          <div className="small muted">Second picture, posted with it: the updated board and standings.</div>
          <div style={{ border: '1px solid var(--line, #333)', background: '#000', lineHeight: 0 }}>
            <canvas ref={canvas2} style={{ width: '100%', height: 'auto' }} aria-label="Preview of the updated board" />
          </div>
        </>
      )}
      <div className="row">
        <button className="btn primary" disabled={busy || empty || noHook || d.tournament.isSandbox} onClick={post}>
          {busy ? 'Posting…' : 'Post to Discord'}
        </button>
        <button className="btn" disabled={empty} onClick={download}>
          Download PNG
        </button>
        {noHook && <span className="small muted">Add a webhook below to enable posting.</span>}
        {d.tournament.isSandbox && <span className="small muted">Sandboxes never post to Discord.</span>}
      </div>
    </section>
  );
}
