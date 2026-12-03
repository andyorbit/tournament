import { Link } from 'react-router-dom';
import { useApp } from '../lib/app';
import { useApi, mediaUrl } from '../lib/api';
import { artUrl } from '../lib/theme';
import { Avatar, Loading, SectionTitle, statusLabel } from '../components/ui';
import { ActivityFeed } from './Community';
import { Navigate } from 'react-router-dom';

/** Home: the selected tournament's homepage, or a community landing if there is none yet. */
export default function Home() {
  const { tournaments, currentSlug, site, me, isRole } = useApp();
  const t = tournaments.find((x) => x.slug === currentSlug);
  const fame = useApi<{ champions: { id: string; name: string; champion: string; champion_avatar: string | null; slug: string }[] }>(me?.user || me?.accessMode !== 'private' ? '/api/hall-of-fame' : null);
  if (!site) return <Loading />;
  if (t) return <Navigate to={`/t/${t.slug}`} replace />;
  return (
    <>
      <section className="hero">
        <div className="art" style={{ backgroundImage: `url(${artUrl(site.theme.heroArt)})` }} />
        <div className="shell">
          <div className="kicker">{site.community.name}</div>
          <h1>{site.theme.siteName}</h1>
          <p className="lede">Tournaments, rivalries and battle reports for our group. Every match remembered.</p>
          <div className="row" style={{ marginTop: '1rem' }}>
            {isRole('admin') ? (
              <Link className="btn primary lg" to="/admin/tournaments/new">
                Create the first tournament
              </Link>
            ) : (
              <Link className="btn primary lg" to="/tournaments">
                View tournaments
              </Link>
            )}
          </div>
        </div>
      </section>
      <div className="shell page grid grid-main">
        <section className="plate">
          <SectionTitle>Recent activity</SectionTitle>
          <HomeFeed />
        </section>
        <aside className="stack">
          <section className="plate">
            <SectionTitle as="h3">Tournaments</SectionTitle>
            {tournaments.length ? (
              tournaments.map((x) => (
                <div key={x.id}>
                  <Link to={`/t/${x.slug}`}>{x.name}</Link> <span className="badge">{statusLabel(x.status)}</span>
                </div>
              ))
            ) : (
              <p className="muted">None yet.</p>
            )}
          </section>
          {!!fame.data?.champions.length && (
            <section className="plate">
              <SectionTitle as="h3">Champions</SectionTitle>
              {fame.data.champions.slice(0, 5).map((c) => (
                <div key={c.id} className="who" style={{ marginBottom: 8 }}>
                  <Avatar mediaId={c.champion_avatar} name={c.champion} size={32} />
                  <span>
                    <strong>{c.champion}</strong> <span className="muted small">— {c.name}</span>
                  </span>
                </div>
              ))}
            </section>
          )}
        </aside>
      </div>
    </>
  );
}

function HomeFeed() {
  const feed = useApi<{ activity: never[] }>('/api/activity');
  if (!feed.data) return <Loading />;
  return <ActivityFeed items={feed.data.activity} />;
}

export { mediaUrl };
