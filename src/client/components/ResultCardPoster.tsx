import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { canvasToPng, drawCard } from '../lib/discordCard';
import { boardCardSpec, cardContext, resultCardSpec, useSigils } from '../lib/cardContext';
import type { TournamentDetail } from '../lib/types';

/**
 * After a result is reported, draw the dramatic result card (portraits, factions, the updated
 * board and table) in the browser and post it to the tournament's results channel.
 */
type Job = { matchId: string };
let enqueue: ((j: Job) => void) | null = null;
export function postResultCard(j: Job) {
  enqueue?.(j);
}

const FALLBACK = "Your result is saved, but its picture couldn't be posted to Discord. A plain text result follows if one is set up.";

const NONE: TournamentDetail['participants'] = [];

export function ResultCardPoster() {
  const { site, toast } = useApp();
  const [job, setJob] = useState<(Job & { d: TournamentDetail }) | null>(null);
  const { sigils, hidden } = useSigils(job?.d.participants ?? NONE);
  const started = useRef<string | null>(null);
  useEffect(() => {
    enqueue = async (j) => {
      try {
        const mt = await api<{ tournament: { id: string } }>(`/api/matches/${j.matchId}`);
        const d = await api<TournamentDetail>(`/api/tournaments/${mt.tournament.id}`);
        if (!d.tournament.discord?.posting) return;
        started.current = null;
        setJob({ ...j, d });
      } catch (e) {
        toast(`${FALLBACK} (${(e as Error).message})`, 'error');
      }
    };
    return () => {
      enqueue = null;
    };
  }, [toast]);
  useEffect(() => {
    if (!job || started.current === job.matchId) return;
    // Wait one frame so the hidden faction sigils have been turned into images.
    const want = new Set(job.d.participants.filter((p) => p.faction_name && !p.faction_icon_media_id).map((p) => `${p.faction_preset ?? ''}|${p.faction_colour ?? '#c9a24a'}`));
    if ([...want].some((k) => !sigils[k])) return;
    started.current = job.matchId;
    const ctx = cardContext(job.d, site, sigils);
    const spec = resultCardSpec(ctx, job.matchId);
    if (!spec) {
      toast(FALLBACK, 'error');
      setJob(null);
      return;
    }
    const board = boardCardSpec(ctx);
    (async () => {
      const canvas = document.createElement('canvas');
      await drawCard(canvas, spec);
      const fd = new FormData();
      fd.append('image', await canvasToPng(canvas), 'card.png');
      if (board.groups.length || board.standings) {
        const c2 = document.createElement('canvas');
        await drawCard(c2, board);
        fd.append('board', await canvasToPng(c2), 'board.png');
      }
      const res = await fetch(`/api/matches/${job.matchId}/result-card`, { method: 'POST', body: fd, credentials: 'same-origin' });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { message?: string }).message ?? `error ${res.status}`);
    })()
      .catch((e) => toast(`${FALLBACK} (${(e as Error).message})`, 'error'))
      .finally(() => setJob(null));
  }, [job, sigils, site, toast]);
  return <>{job && hidden}</>;
}
