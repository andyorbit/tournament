import { useState } from 'react';
import { api, del, put, useApi } from '../../lib/api';
import { useApp } from '../../lib/app';
import { fmtDateTime } from '../../lib/format';
import { ErrorState, Loading, Modal, SectionTitle } from '../../components/ui';

interface Rule {
  id: string;
  name: string;
  description: string | null;
  enabled: number;
  trigger: string;
  offset_minutes: number;
  recipients: string;
  channels: string[];
  scope_type: string;
  scope_id: string | null;
  respect_quiet_hours: number;
  expires_after_minutes: number;
  template_id: string | null;
}
interface Tpl {
  id: string;
  trigger: string;
  name: string;
  subject: string;
  body: string;
  discord: string | null;
}

const offsetText = (m: number) => (m === 0 ? 'immediately' : m < 0 ? `${fmtOffset(-m)} before` : `${fmtOffset(m)} after`);
const fmtOffset = (m: number) => (m % 1440 === 0 ? `${m / 1440} day(s)` : m % 60 === 0 ? `${m / 60} hour(s)` : `${m} min`);

export function AdminNotifications() {
  const q = useApi<{ rules: Rule[]; templates: Tpl[]; defaults: Record<string, { subject: string; body: string; discord: string }>; variables: string[]; triggers: string[] }>('/api/admin/notification-rules');
  const deliveries = useApi<{ deliveries: { id: string; channel: string; trigger: string; status: string; due_at: string; sent_at: string | null; attempts: number; last_error: string | null; rule_name: string | null; recipient: string | null }[]; counts: { status: string; n: number }[] }>('/api/admin/deliveries');
  const { toast, tournaments } = useApp();
  const [edit, setEdit] = useState<Partial<Rule> | null>(null);
  const [tpl, setTpl] = useState<Partial<Tpl> | null>(null);
  if (q.loading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={q.reload} />;
  const d = q.data;
  return (
    <div className="stack">
      <h1 style={{ fontSize: '2rem' }}>Notifications</h1>
      <section className="plate">
        <SectionTitle as="h3" right={<button className="btn sm primary" onClick={() => setEdit({ name: '', enabled: 1, trigger: 'match_upcoming', offset_minutes: -60, recipients: 'participants', channels: ['inbox'], scope_type: 'global', respect_quiet_hours: 1, expires_after_minutes: 60 })}>New rule</button>}>Rules</SectionTitle>
        <p className="small muted">A central dispatcher runs every minute. Reminders are recalculated whenever a fixture moves, and dropped when a match is completed or cancelled. Results never need confirmation, so there are no confirmation reminders.</p>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Rule</th>
                <th>When</th>
                <th>Channels</th>
                <th>Scope</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.rules.map((r) => (
                <tr key={r.id} style={{ opacity: r.enabled ? 1 : 0.5 }}>
                  <td>
                    <strong>{r.name}</strong>
                    <div className="tiny muted">{r.trigger.replace(/_/g, ' ')}</div>
                  </td>
                  <td className="small">{offsetText(r.offset_minutes)}</td>
                  <td className="small">{r.channels.join(', ')}</td>
                  <td className="small">{r.scope_type === 'tournament' ? tournaments.find((t) => t.id === r.scope_id)?.name : r.scope_type}</td>
                  <td>
                    <div className="row nowrap">
                      <button className="btn sm" onClick={() => setEdit(r)}>
                        Edit
                      </button>
                      <button className="btn sm ghost" onClick={async () => { await put(`/api/admin/notification-rules/${r.id}`, toInput({ ...r, enabled: r.enabled ? 0 : 1 })); q.reload(); }}>
                        {r.enabled ? 'Pause' : 'Resume'}
                      </button>
                      <button className="btn sm ghost" onClick={async () => { const x = await api<{ note: string }>(`/api/admin/notification-rules/${r.id}/duplicate`, { body: {} }); toast(x.note); q.reload(); }}>
                        Duplicate
                      </button>
                      <button className="btn sm ghost" onClick={async () => { if (confirm(`Delete “${r.name}”?`)) { await del(`/api/admin/notification-rules/${r.id}`); q.reload(); } }}>
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="plate">
        <SectionTitle as="h3" right={<button className="btn sm" onClick={() => setTpl({ trigger: 'match_upcoming', name: 'Custom reminder', subject: d.defaults.match_upcoming.subject, body: d.defaults.match_upcoming.body, discord: d.defaults.match_upcoming.discord })}>New template</button>}>Templates</SectionTitle>
        <p className="small muted">Rules without a custom template use the built-in wording. Variables: {d.variables.map((v) => `{{${v}}}`).join(' ')}</p>
        {d.templates.map((t) => (
          <div key={t.id} className="row between" style={{ padding: '0.3rem 0' }}>
            <span>
              {t.name} <span className="tiny muted">({t.trigger})</span>
            </span>
            <button className="btn sm" onClick={() => setTpl(t)}>
              Edit
            </button>
          </div>
        ))}
      </section>
      <section className="plate">
        <SectionTitle as="h3" right={<span className="small">{deliveries.data?.counts.map((c) => `${c.status}: ${c.n}`).join(' · ')}</span>}>Delivery history</SectionTitle>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Due</th>
                <th>Rule</th>
                <th>To</th>
                <th>Channel</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {deliveries.data?.deliveries.map((x) => (
                <tr key={x.id}>
                  <td className="small">{fmtDateTime(x.due_at)}</td>
                  <td className="small">{x.rule_name ?? x.trigger}</td>
                  <td className="small">{x.recipient ?? (x.channel === 'discord' ? 'channel' : '—')}</td>
                  <td className="small">{x.channel}</td>
                  <td>
                    <span className={`badge ${x.status === 'sent' ? 'ok' : x.status === 'failed' ? 'bad' : x.status === 'pending' ? 'gold' : ''}`}>{x.status}</span>
                    {x.last_error && <div className="tiny muted">{x.last_error}</div>}
                  </td>
                  <td>
                    {x.status === 'failed' && (
                      <button className="btn sm" onClick={async () => { await api(`/api/admin/deliveries/${x.id}/retry`, { body: {} }); deliveries.reload(); }}>
                        Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {edit && <RuleEditor rule={edit} templates={d.templates} triggers={d.triggers} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.reload(); }} />}
      {tpl && <TemplateEditor t={tpl} triggers={d.triggers} onClose={() => setTpl(null)} onSaved={() => { setTpl(null); q.reload(); }} />}
    </div>
  );
}

function toInput(r: Partial<Rule>) {
  return { name: r.name, description: r.description ?? null, enabled: !!r.enabled, trigger: r.trigger, offsetMinutes: r.offset_minutes ?? 0, recipients: r.recipients, channels: r.channels, scopeType: r.scope_type, scopeId: r.scope_id ?? null, respectQuietHours: !!r.respect_quiet_hours, expiresAfterMinutes: r.expires_after_minutes ?? 60, templateId: r.template_id ?? null };
}

function RuleEditor({ rule, templates, triggers, onClose, onSaved }: { rule: Partial<Rule>; templates: Tpl[]; triggers: string[]; onClose: () => void; onSaved: () => void }) {
  const [r, setR] = useState(rule);
  const { tournaments, toast } = useApp();
  const games = useApi<{ games: { id: string; name: string }[] }>('/api/games');
  const before = (r.offset_minutes ?? 0) < 0;
  return (
    <Modal title={r.id ? 'Edit rule' : 'New rule'} onClose={onClose} wide>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            if (r.id) await put(`/api/admin/notification-rules/${r.id}`, toInput(r));
            else await api('/api/admin/notification-rules', { body: toInput(r) });
            onSaved();
          } catch (er) {
            toast((er as Error).message, 'error');
          }
        }}
      >
        <div className="grid grid-2">
          <div className="field">
            <label htmlFor="rn">Name</label>
            <input id="rn" type="text" required value={r.name ?? ''} onChange={(e) => setR({ ...r, name: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="rt">Trigger</label>
            <select id="rt" value={r.trigger} onChange={(e) => setR({ ...r, trigger: e.target.value })}>
              {triggers.map((t) => (
                <option key={t} value={t}>
                  {t.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ro">Timing</label>
            <div className="row nowrap">
              <input id="ro" type="number" min={0} value={Math.abs(r.offset_minutes ?? 0)} onChange={(e) => setR({ ...r, offset_minutes: (before ? -1 : 1) * Math.abs(+e.target.value) })} style={{ width: 120 }} />
              <span>minutes</span>
              <select value={before ? 'before' : 'after'} onChange={(e) => setR({ ...r, offset_minutes: (e.target.value === 'before' ? -1 : 1) * Math.abs(r.offset_minutes ?? 0) })} style={{ width: 'auto' }} aria-label="Before or after">
                <option value="before">before (scheduled matches)</option>
                <option value="after">after the event</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="rr">Recipients</label>
            <select id="rr" value={r.recipients} onChange={(e) => setR({ ...r, recipients: e.target.value })}>
              <option value="participants">The match's players</option>
              <option value="tournament_players">Everyone in the tournament (+ subscribers)</option>
              <option value="all_players">Every community member</option>
              <option value="admins">Administrators</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="rs">Scope</label>
            <select id="rs" value={r.scope_type === 'global' ? 'global' : `${r.scope_type}:${r.scope_id}`} onChange={(e) => { const [st, sid] = e.target.value.split(':'); setR({ ...r, scope_type: st, scope_id: sid ?? null }); }}>
              <option value="global">All tournaments</option>
              {games.data?.games.map((g) => (
                <option key={g.id} value={`game:${g.id}`}>
                  Game: {g.name}
                </option>
              ))}
              {tournaments.map((t) => (
                <option key={t.id} value={`tournament:${t.id}`}>
                  Tournament: {t.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="rtp">Template</label>
            <select id="rtp" value={r.template_id ?? ''} onChange={(e) => setR({ ...r, template_id: e.target.value || null })}>
              <option value="">Built-in wording</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="rex">Expire if not sent within (minutes)</label>
            <input id="rex" type="number" min={0} value={r.expires_after_minutes ?? 60} onChange={(e) => setR({ ...r, expires_after_minutes: +e.target.value })} />
            <div className="hint">Prevents stale reminders after an outage. Before-match reminders always expire at match time.</div>
          </div>
        </div>
        <div className="row" role="group" aria-label="Channels">
          {['inbox', 'email', 'discord', 'push'].map((ch) => (
            <label key={ch} className="check">
              <input type="checkbox" checked={r.channels?.includes(ch)} onChange={(e) => setR({ ...r, channels: e.target.checked ? [...(r.channels ?? []), ch] : (r.channels ?? []).filter((x) => x !== ch) })} />
              {ch}
            </label>
          ))}
          <label className="check">
            <input type="checkbox" checked={!!r.respect_quiet_hours} onChange={(e) => setR({ ...r, respect_quiet_hours: e.target.checked ? 1 : 0 })} /> Respect quiet hours
          </label>
          <label className="check">
            <input type="checkbox" checked={!!r.enabled} onChange={(e) => setR({ ...r, enabled: e.target.checked ? 1 : 0 })} /> Enabled
          </label>
        </div>
        <button className="btn primary" style={{ marginTop: '1rem' }}>
          Save rule
        </button>
      </form>
    </Modal>
  );
}

function TemplateEditor({ t, triggers, onClose, onSaved }: { t: Partial<Tpl>; triggers: string[]; onClose: () => void; onSaved: () => void }) {
  const [x, setX] = useState(t);
  const [prev, setPrev] = useState<{ subject: string; text: string; discord: string; unknown: string[] } | null>(null);
  const { toast } = useApp();
  return (
    <Modal title="Notification template" onClose={onClose} wide>
      <div className="grid grid-2">
        <div className="stack-sm">
          <div className="field">
            <label htmlFor="tn">Name</label>
            <input id="tn" type="text" value={x.name ?? ''} onChange={(e) => setX({ ...x, name: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="tt">For trigger</label>
            <select id="tt" value={x.trigger} onChange={(e) => setX({ ...x, trigger: e.target.value })}>
              {triggers.map((tr) => (
                <option key={tr}>{tr}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ts">Email subject / title</label>
            <input id="ts" type="text" value={x.subject ?? ''} onChange={(e) => setX({ ...x, subject: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="tb">Message</label>
            <textarea id="tb" value={x.body ?? ''} onChange={(e) => setX({ ...x, body: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="td">Discord message (optional)</label>
            <textarea id="td" value={x.discord ?? ''} onChange={(e) => setX({ ...x, discord: e.target.value })} />
          </div>
          <div className="row">
            <button className="btn" onClick={async () => setPrev(await api('/api/admin/notification-templates/preview', { body: { subject: x.subject, body: x.body, discord: x.discord || null } }))}>
              Preview
            </button>
            <button
              className="btn primary"
              onClick={async () => {
                try {
                  await api(`/api/admin/notification-templates${x.id ? `?id=${x.id}` : ''}`, { body: { trigger: x.trigger, name: x.name, subject: x.subject, body: x.body, discord: x.discord || null } });
                  onSaved();
                } catch (e) {
                  toast((e as Error).message, 'error');
                }
              }}
            >
              Save
            </button>
          </div>
        </div>
        <div>
          {prev && (
            <div className="stack-sm">
              {prev.unknown.length > 0 && <div className="notice bad">Unknown variables: {prev.unknown.join(', ')}</div>}
              <div className="plate tight">
                <div className="ui tiny muted">Email</div>
                <strong>{prev.subject}</strong>
                <p className="small">{prev.text}</p>
              </div>
              <div className="plate tight">
                <div className="ui tiny muted">Discord</div>
                <p className="small">{prev.discord}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
