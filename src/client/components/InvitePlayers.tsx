import { useState } from 'react';
import { api, useApi } from '../lib/api';
import { useApp } from '../lib/app';
import type { TournamentDetail } from '../lib/types';
import { Avatar, ErrorState, Loading, SectionTitle } from './ui';

export interface InviteCandidate {
  id: string;
  name: string;
  avatar: string | null;
  discord: boolean;
  games: string[] | null;
  plays: boolean;
  status: 'entered' | 'invited' | 'declined' | null;
}
export interface InviteOptions {
  players: InviteCandidate[];
  channel: { borrowedFrom: string | null } | null;
}
export interface InviteResult {
  invited: number;
  pinged: number;
  notPinged: string[];
  discord: { posted: boolean; error?: string };
}

/** One sentence (or two) saying exactly who was reached, and how. */
export function inviteSummary(r: InviteResult, wantedDiscord: boolean) {
  const s = [`${r.invited} player${r.invited === 1 ? '' : 's'} invited.`];
  if (wantedDiscord && r.discord.posted) s.push(`Posted to Discord, mentioning ${r.pinged}.`);
  if (wantedDiscord && r.discord.error) s.push(`Discord problem: ${r.discord.error} The invitations are in their site inboxes.`);
  if (wantedDiscord && r.discord.posted && r.notPinged.length) s.push(`Not mentioned (Discord not linked, or notifications off): ${r.notPinged.join(', ')}.`);
  return s.join(' ');
}

/** Tick list of registered players, with who can be reached on Discord. */
export function InvitePicker({ options, selected, onChange, exclude = [] }: { options: InviteOptions; selected: string[]; onChange: (ids: string[]) => void; exclude?: string[] }) {
  const open = options.players.filter((p) => p.status !== 'entered' && !exclude.includes(p.id));
  const suggested = open.filter((p) => p.plays).map((p) => p.id);
  const unlinked = open.filter((p) => selected.includes(p.id) && !p.discord);
  if (!open.length) return <p className="muted">Everyone who is registered is already in.</p>;
  return (
    <div className="stack-sm">
      <div className="row">
        <button type="button" className="btn sm" onClick={() => onChange(suggested)}>
          Select all ({suggested.length})
        </button>
        <button type="button" className="btn sm ghost" disabled={!selected.length} onClick={() => onChange([])}>
          Clear
        </button>
        <span className="small muted">{selected.length} selected</span>
      </div>
      {open.map((p) => (
        <label key={p.id} className="check">
          <input type="checkbox" checked={selected.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...selected, p.id] : selected.filter((x) => x !== p.id))} />
          <Avatar mediaId={p.avatar} name={p.name} size={28} /> {p.name}
          {p.status === 'invited' && <span className="badge gold">Invited, no answer</span>}
          {p.status === 'declined' && <span className="badge">Declined</span>}
          {!p.discord && <span className="badge warn">Discord not linked</span>}
          {!p.plays && <span className="badge">Doesn't play this game</span>}
        </label>
      ))}
      {unlinked.length > 0 && (
        <p className="small notice warn">
          {unlinked.map((p) => p.name).join(', ')} {unlinked.length === 1 ? "hasn't" : "haven't"} linked Discord, so Discord can't notify them. They are named in the post and get the invitation in their site inbox.
        </p>
      )}
    </div>
  );
}

export function ChannelNote({ channel }: { channel: InviteOptions['channel'] }) {
  if (!channel) return <p className="small notice warn">No Discord webhook is set up, so invitations will only reach site inboxes. Add a webhook on the tournament's Discord tab.</p>;
  return (
    <p className="small muted">
      One post goes to {channel.borrowedFrom ? `the announcements channel used by ${channel.borrowedFrom} (this tournament has none of its own)` : "this tournament's announcements channel"}, mentioning each player, with a link to accept or decline.
    </p>
  );
}

/** Organiser panel: invite registered players and follow their answers. */
export function InvitePanel({ d, onDone }: { d: TournamentDetail; onDone: () => void }) {
  const { toast } = useApp();
  const q = useApi<InviteOptions>(`/api/tournaments/invite-options?tournament=${d.tournament.id}`);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [discord, setDiscord] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const open = d.tournament.status === 'registration_open' || d.lateEntry.open;
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  const o = q.data;
  const count = (s: InviteCandidate['status']) => o.players.filter((p) => p.status === s).length;
  const useDiscord = discord && !!o.channel;
  const send = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await api<InviteResult>(`/api/tournaments/${d.tournament.id}/invitations`, { body: { playerIds: selected, discord: useDiscord, message: message.trim() || null } });
      setResult(inviteSummary(r, useDiscord));
      setSelected([]);
      setMessage('');
      q.reload();
      onDone();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="plate stack-sm">
      <SectionTitle as="h3" right={<span className="small muted">{count('entered')} in · {count('invited')} waiting · {count('declined')} declined</span>}>
        Invite registered players
      </SectionTitle>
      {!open ? (
        <p className="notice warn">Registration is not open, so nobody could accept. Set the status to Registration open on the Control tab first.</p>
      ) : (
        <>
          <InvitePicker options={o} selected={selected} onChange={setSelected} />
          <div className="field">
            <label htmlFor="invite-msg">Message (optional)</label>
            <input id="invite-msg" type="text" maxLength={300} value={message} onChange={(e) => setMessage(e.target.value)} />
          </div>
          {o.channel && (
            <label className="check">
              <input type="checkbox" checked={discord} onChange={(e) => setDiscord(e.target.checked)} /> Post to Discord
            </label>
          )}
          {(discord || !o.channel) && <ChannelNote channel={o.channel} />}
          {result && <div className="notice" role="status">{result}</div>}
          <div>
            <button className="btn primary" disabled={busy || !selected.length} onClick={send}>
              {busy ? 'Sending…' : `Send ${selected.length || ''} invitation${selected.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
