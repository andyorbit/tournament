import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, mediaUrl, put, useApi } from '../../lib/api';
import { useApp } from '../../lib/app';
import { ErrorState, Loading, SectionTitle, Sigil } from '../../components/ui';
import { MediaPicker } from '../../components/media';
import { ThemeEditor } from './AdminBranding';
import { OrderedList } from './ConfigEditor';

export function AdminGames() {
  const q = useApi<{ games: { id: string; name: string; genre: string | null; status: string; version: string | null }[] }>('/api/games');
  const nav = useNavigate();
  const [name, setName] = useState('');
  if (q.loading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.reload} />;
  return (
    <div className="stack">
      <h1 style={{ fontSize: '2rem' }}>Games</h1>
      <p className="muted">Every game is configuration, not code. Add a completely different game here — with its own terminology, factions (or teams, classes…), maps and artwork — and run tournaments for it straight away.</p>
      <section className="plate">
        {q.data!.games.map((g) => (
          <div key={g.id} className="row between" style={{ padding: '0.5rem 0', borderBottom: '1px solid var(--line-soft)' }}>
            <span>
              <Link to={`/admin/games/${g.id}`}>{g.name}</Link> <span className="small muted">{g.genre} {g.version ? `· ${g.version}` : ''}</span>
            </span>
            <span className="badge">{g.status}</span>
          </div>
        ))}
        <form
          className="row nowrap"
          style={{ marginTop: '1rem' }}
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await api<{ game: { id: string } }>('/api/games', { body: { name } });
            nav(`/admin/games/${r.game.id}`);
          }}
        >
          <input type="text" placeholder="New game name" value={name} onChange={(e) => setName(e.target.value)} aria-label="New game name" required />
          <button className="btn primary">Add game</button>
        </form>
      </section>
    </div>
  );
}

interface Game {
  id: string;
  name: string;
  description: string | null;
  genre: string | null;
  version: string | null;
  status: string;
  logo_media_id: string | null;
  banner_media_id: string | null;
  theme: Record<string, unknown>;
  terminology: Record<string, string>;
  features: { factions: boolean; heroes: boolean; maps: boolean; score: boolean };
  match_types: string[];
  custom_fields: { key: string; label: string; type: string; appliesTo: string; options?: string[]; hidden?: boolean }[];
  factions: { id: string; name: string; short_name: string | null; colour: string | null; icon_preset: string | null; icon_media_id: string | null; status: string; verified: number; description: string | null }[];
  heroes: { id: string; name: string; faction_id: string | null; status: string; portrait_media_id: string | null; verified: number }[];
  maps: { id: string; name: string; status: string; image_media_id: string | null; players: string | null; verified: number }[];
}

export function GameEditor() {
  const { id } = useParams();
  const q = useApi<{ game: Game }>(`/api/games/${id}`);
  const { toast } = useApp();
  const [g, setG] = useState<Game | null>(null);
  const [picker, setPicker] = useState<null | 'logo' | 'banner'>(null);
  useEffect(() => {
    if (q.data) setG(q.data.game);
  }, [q.data]);
  if (q.loading || !g) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={q.reload} />;
  const save = async (patch: Record<string, unknown>) => {
    try {
      await put(`/api/games/${g.id}`, patch);
      toast('Saved');
      q.reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const t = g.terminology;
  return (
    <div className="stack">
      <div className="row between">
        <h1 style={{ margin: 0, fontSize: '2rem' }}>{g.name}</h1>
        <Link to="/admin/games">All games</Link>
      </div>
      <section className="plate">
        <SectionTitle as="h3">Details</SectionTitle>
        <div className="grid grid-3">
          <div className="field">
            <label htmlFor="gn">Name</label>
            <input id="gn" type="text" value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="gg">Genre</label>
            <input id="gg" type="text" value={g.genre ?? ''} onChange={(e) => setG({ ...g, genre: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="gv">Current version / patch</label>
            <input id="gv" type="text" value={g.version ?? ''} onChange={(e) => setG({ ...g, version: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="gd">Description</label>
          <textarea id="gd" value={g.description ?? ''} onChange={(e) => setG({ ...g, description: e.target.value })} />
        </div>
        <div className="grid grid-3">
          {(['faction', 'hero', 'map', 'army'] as const).map((k) => (
            <div className="field" key={k}>
              <label htmlFor={`t-${k}`}>Word for “{k}”</label>
              <input id={`t-${k}`} type="text" value={t[k] ?? ''} onChange={(e) => setG({ ...g, terminology: { ...t, [k]: e.target.value } })} placeholder={k} />
            </div>
          ))}
        </div>
        <div className="row">
          {(['factions', 'heroes', 'maps', 'score'] as const).map((k) => (
            <label className="check" key={k}>
              <input type="checkbox" checked={g.features[k]} onChange={(e) => setG({ ...g, features: { ...g.features, [k]: e.target.checked } })} />
              Uses {k === 'score' ? 'in-game scores' : k}
            </label>
          ))}
        </div>
        <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor="mt">Match types (comma separated)</label>
          <input id="mt" type="text" value={g.match_types.join(', ')} onChange={(e) => setG({ ...g, match_types: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} />
        </div>
        <div className="row">
          {g.logo_media_id && <img src={mediaUrl(g.logo_media_id, 'thumb')!} alt="" style={{ height: 48 }} />}
          <button className="btn sm" onClick={() => setPicker('logo')}>
            Logo
          </button>
          {g.banner_media_id && <img src={mediaUrl(g.banner_media_id, 'thumb')!} alt="" style={{ height: 48 }} />}
          <button className="btn sm" onClick={() => setPicker('banner')}>
            Banner
          </button>
          <span className="grow" />
          <button className="btn" onClick={() => save({ status: g.status === 'active' ? 'archived' : 'active' })}>
            {g.status === 'active' ? 'Archive game' : 'Restore game'}
          </button>
          <button className="btn primary" onClick={() => save({ name: g.name, genre: g.genre, version: g.version, description: g.description, terminology: g.terminology, features: g.features, matchTypes: g.match_types })}>
            Save details
          </button>
        </div>
      </section>
      {g.features.factions && <Collection kind="factions" title={`${t.faction ?? 'Faction'}s`} game={g} reload={q.reload} />}
      {g.features.heroes && <Collection kind="heroes" title={`${t.hero ?? 'Hero'}es`} game={g} reload={q.reload} />}
      {g.features.maps && <Collection kind="maps" title={`${t.map ?? 'Map'}s`} game={g} reload={q.reload} />}
      <CustomFields g={g} save={save} />
      <ThemeEditor level="game" initial={g.theme} onSave={(theme) => save({ theme })} />
      {picker && <MediaPicker onPick={(r) => { setPicker(null); if (r.startsWith('media:')) void save({ [picker === 'logo' ? 'logoMediaId' : 'bannerMediaId']: r.slice(6) }); }} onClose={() => setPicker(null)} />}
    </div>
  );
}

const PRESETS = ['shield', 'jaw', 'monolith', 'cog', 'diamond'];

function Collection({ kind, title, game, reload }: { kind: 'factions' | 'heroes' | 'maps'; title: string; game: Game; reload: () => void }) {
  const { toast } = useApp();
  const items = game[kind] as (Game['factions'][number] & Game['heroes'][number] & Game['maps'][number])[];
  const [name, setName] = useState('');
  const [faction, setFaction] = useState('');
  const [picker, setPicker] = useState<string | null>(null);
  const call = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const update = (eid: string, body: Record<string, unknown>) => call(() => put(`/api/games/${game.id}/c/${kind}/${eid}`, body));
  return (
    <section className="plate">
      <SectionTitle as="h3">{title}</SectionTitle>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Name</th>
              {kind === 'factions' && <th>Colour & icon</th>}
              {kind === 'heroes' && <th>Belongs to</th>}
              {kind === 'maps' && <th>Image</th>}
              <th>Status</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {items.map((x) => (
              <tr key={x.id}>
                <td>
                  <input type="text" defaultValue={x.name} aria-label="Name" onBlur={(e) => e.target.value !== x.name && update(x.id, { name: e.target.value })} />
                </td>
                {kind === 'factions' && (
                  <td>
                    <div className="row nowrap">
                      <input type="color" value={x.colour ?? '#c9a24a'} aria-label="Colour" onChange={(e) => update(x.id, { colour: e.target.value })} />
                      <select value={x.icon_preset ?? ''} aria-label="Icon" onChange={(e) => update(x.id, { icon_preset: e.target.value })} style={{ width: 'auto' }}>
                        {PRESETS.map((p) => (
                          <option key={p}>{p}</option>
                        ))}
                      </select>
                      <Sigil preset={x.icon_preset} colour={x.colour} mediaId={x.icon_media_id} size={24} />
                      <button className="btn sm ghost" onClick={() => setPicker(x.id)}>
                        Upload icon
                      </button>
                    </div>
                  </td>
                )}
                {kind === 'heroes' && (
                  <td>
                    <select value={x.faction_id ?? ''} aria-label="Faction" onChange={(e) => update(x.id, { faction_id: e.target.value || null })} style={{ width: 'auto' }}>
                      <option value="">Any</option>
                      {game.factions.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </td>
                )}
                {kind === 'maps' && (
                  <td>
                    <div className="row nowrap">
                      {x.image_media_id && <img src={mediaUrl(x.image_media_id, 'thumb')!} alt="" style={{ width: 60 }} />}
                      <button className="btn sm ghost" onClick={() => setPicker(x.id)}>
                        Image
                      </button>
                    </div>
                  </td>
                )}
                <td>
                  <select value={x.status} aria-label="Status" onChange={(e) => update(x.id, { status: e.target.value })} style={{ width: 'auto' }}>
                    <option value="active">Active</option>
                    <option value="disabled">Disabled (hidden from new selections)</option>
                    <option value="archived">Archived</option>
                  </select>
                </td>
                <td>{x.verified ? <span className="badge ok">From launch info</span> : <span className="badge warn">Placeholder — edit me</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details style={{ marginTop: 8 }}>
        <summary className="small">Reorder</summary>
        <OrderedList items={items.map((x) => x.id)} label={`${title} order`} onChange={(order) => call(() => api(`/api/games/${game.id}/c/${kind}/reorder`, { body: { order } }))} render={(id) => items.find((x) => x.id === id)?.name ?? id} />
      </details>
      <form
        className="row"
        style={{ marginTop: '0.75rem' }}
        onSubmit={async (e) => {
          e.preventDefault();
          await call(() => api(`/api/games/${game.id}/c/${kind}`, { body: { name, ...(kind === 'heroes' && faction ? { faction_id: faction } : {}) } }));
          setName('');
        }}
      >
        <input type="text" placeholder={`New ${title.toLowerCase().replace(/e?s$/, '')}`} value={name} onChange={(e) => setName(e.target.value)} aria-label="New item name" required style={{ width: 260 }} />
        {kind === 'heroes' && (
          <select value={faction} onChange={(e) => setFaction(e.target.value)} aria-label="Faction" style={{ width: 'auto' }}>
            <option value="">Any faction</option>
            {game.factions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        )}
        <button className="btn">Add</button>
      </form>
      <p className="tiny muted">Nothing is deleted: disabled or archived items stay attached to past matches so history is preserved.</p>
      {picker && <MediaPicker onPick={(r) => { const eid = picker; setPicker(null); if (r.startsWith('media:')) void update(eid, { [kind === 'factions' ? 'icon_media_id' : kind === 'maps' ? 'image_media_id' : 'portrait_media_id']: r.slice(6) }); }} onClose={() => setPicker(null)} />}
    </section>
  );
}

function CustomFields({ g, save }: { g: Game; save: (p: Record<string, unknown>) => Promise<void> }) {
  const [fields, setFields] = useState(g.custom_fields);
  return (
    <section className="plate">
      <SectionTitle as="h3">Custom fields</SectionTitle>
      <p className="small muted">Define extra fields for this game (e.g. “Victory points”, “Army list URL”). Stored with the configuration; shown on forms that support them.</p>
      {fields.map((f, i) => (
        <div key={i} className="row nowrap" style={{ marginBottom: 6 }}>
          <input type="text" value={f.label} aria-label="Label" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, label: e.target.value, key: x.key || e.target.value.toLowerCase().replace(/\W+/g, '_').slice(0, 30) } : x)))} />
          <select value={f.type} aria-label="Type" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)))} style={{ width: 'auto' }}>
            {['text', 'number', 'duration', 'boolean', 'select', 'multiselect', 'url', 'image', 'file'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <select value={f.appliesTo} aria-label="Applies to" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, appliesTo: e.target.value } : x)))} style={{ width: 'auto' }}>
            {['player', 'participant', 'match', 'game', 'result'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={!!f.hidden} onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, hidden: e.target.checked } : x)))} /> hidden
          </label>
          <button className="btn sm ghost" onClick={() => setFields(fields.filter((_, j) => j !== i))} aria-label="Remove field">
            ✕
          </button>
        </div>
      ))}
      <div className="row">
        <button className="btn sm" onClick={() => setFields([...fields, { key: '', label: '', type: 'text', appliesTo: 'result' }])}>
          Add field
        </button>
        <button className="btn sm primary" onClick={() => save({ customFields: fields.filter((f) => f.key && f.label) })}>
          Save fields
        </button>
      </div>
    </section>
  );
}
