import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useApp } from '../lib/app';
import { artUrl } from '../lib/theme';
import { api, useApi } from '../lib/api';
import { Icon } from './ui';

export function Layout({ children }: { children: ReactNode }) {
  const { me, site, isRole, tournaments, currentSlug } = useApp();
  const [drawer, setDrawer] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const loc = useLocation();
  const signedIn = !!me?.user;
  const inbox = useApi<{ unread: number }>(signedIn ? '/api/inbox' : null, { poll: 60000 });
  useEffect(() => setDrawer(false), [loc.pathname]);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    addEventListener('online', on);
    addEventListener('offline', off);
    return () => {
      removeEventListener('online', on);
      removeEventListener('offline', off);
    };
  }, []);
  const current = tournaments.find((t) => t.slug === currentSlug);
  const links: { to: string; label: string; show: boolean }[] = [
    { to: '/', label: 'Home', show: true },
    { to: '/dashboard', label: 'My Dashboard', show: signedIn },
    { to: '/tournaments', label: 'Tournaments', show: true },
    { to: '/players', label: 'Players', show: true },
    { to: '/archive', label: 'Match Archive', show: true },
    { to: '/hall-of-fame', label: 'Hall of Fame', show: true },
    { to: '/community', label: 'Community', show: true },
    { to: '/admin', label: 'Administration', show: isRole('moderator') },
  ];
  return (
    <>
      {!online && <div className="offline" role="status">You are offline — information shown may be out of date and changes cannot be saved.</div>}
      {signedIn && me.providers.discord && !me.user!.identities.some((i) => i.provider === 'discord') && (
        <div className="notice warn row between" style={{ justifyContent: 'center', gap: '1rem' }}>
          <span>Link your Discord account: it's how you'll sign in and be told about matches.</span>
          <a className="btn sm" href="/api/auth/discord/start?mode=link">Link Discord</a>
        </div>
      )}
      <header className="topbar">
        <div className="shell topbar-inner">
          <Link to="/" className="brand" aria-label={`${site?.theme.siteName ?? 'Home'} home`}>
            <img src={artUrl(site?.theme.logo ?? 'art:crest')} alt="" />
            <span>{site?.theme.siteName ?? ''}</span>
          </Link>
          <nav className="nav main" aria-label="Main">
            {links
              .filter((l) => l.show)
              .map((l) => (
                <NavLink key={l.to} to={l.to} end={l.to === '/'}>
                  {l.label}
                </NavLink>
              ))}
          </nav>
          <div className="topbar-right">
            {signedIn ? (
              <>
                <Link to="/notifications" className="icon-btn bell" aria-label={`Notifications${inbox.data?.unread ? `, ${inbox.data.unread} unread` : ''}`}>
                  <Icon name="bell" />
                  {!!inbox.data?.unread && <span className="dot">{inbox.data.unread}</span>}
                </Link>
                <Link to="/profile" className="btn sm ghost hide-mobile">
                  {me!.user!.displayName}
                </Link>
              </>
            ) : (
              <Link to="/login" className="btn sm primary">
                Sign in
              </Link>
            )}
            <button className="icon-btn menu-btn" aria-label="Open menu" aria-expanded={drawer} onClick={() => setDrawer(true)}>
              <Icon name="menu" />
            </button>
          </div>
        </div>
      </header>
      {current && <TournamentBar />}
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <footer className="shell small muted" style={{ padding: '2rem 1rem 6rem', borderTop: '1px solid var(--line-soft)', display: 'flex', gap: '1rem', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <span>{site?.community.name}</span>
        <span>
          <Link to="/privacy">Privacy & community terms</Link>
        </span>
      </footer>
      {signedIn && (
        <nav className="mobile-tabs" aria-label="Quick">
          <NavLink to="/dashboard">
            <Icon name="dash" />
            Me
          </NavLink>
          <NavLink to={current ? `/t/${current.slug}/fixtures` : '/tournaments'}>
            <Icon name="swords" />
            Fixtures
          </NavLink>
          <NavLink to={current ? `/t/${current.slug}/standings` : '/tournaments'}>
            <Icon name="table" />
            Table
          </NavLink>
          <NavLink to={current ? `/t/${current.slug}/live` : '/tournaments'}>
            <Icon name="live" />
            Live
          </NavLink>
          <NavLink to="/notifications">
            <Icon name="bell" />
            Alerts
          </NavLink>
        </nav>
      )}
      {drawer && (
        <div className="drawer" onClick={(e) => e.target === e.currentTarget && setDrawer(false)}>
          <nav aria-label="Menu">
            <div className="row between" style={{ marginBottom: '0.5rem' }}>
              <strong className="ui">Menu</strong>
              <button className="icon-btn" onClick={() => setDrawer(false)} aria-label="Close menu">
                <Icon name="close" />
              </button>
            </div>
            {links
              .filter((l) => l.show)
              .map((l) => (
                <Link key={l.to} to={l.to}>
                  {l.label}
                </Link>
              ))}
            {signedIn && <Link to="/profile">My profile</Link>}
            {signedIn && (
              <a
                href="/"
                onClick={async (e) => {
                  e.preventDefault();
                  await api('/api/auth/logout', { body: {} });
                  location.href = '/login';
                }}
              >
                Sign out
              </a>
            )}
          </nav>
        </div>
      )}
    </>
  );
}

function TournamentBar() {
  const { tournaments, currentSlug, setCurrentSlug } = useApp();
  const nav = useNavigate();
  const params = useParams();
  const loc = useLocation();
  const t = tournaments.find((x) => x.slug === currentSlug)!;
  const hasPlayoffs = t.config?.stages?.some((s) => s.type === 'bracket');
  const games = [...new Map(tournaments.map((x) => [x.gameId, x.gameName ?? 'Game'])).entries()];
  const [game, setGame] = useState(t.gameId);
  useEffect(() => setGame(t.gameId), [t.gameId]);
  void params;
  const inT = loc.pathname.startsWith('/t/');
  return (
    <div className="subnav">
      <div className="shell">
        <div className="selector">
          {games.length > 1 && (
            <select aria-label="Game" value={game} onChange={(e) => setGame(e.target.value)} style={{ minWidth: 150 }}>
              {games.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="Tournament"
            value={currentSlug ?? ''}
            onChange={(e) => {
              setCurrentSlug(e.target.value);
              if (inT) nav(loc.pathname.replace(/^\/t\/[^/]+/, `/t/${e.target.value}`));
            }}
          >
            {tournaments
              .filter((x) => x.gameId === game || games.length < 2)
              .map((x) => (
                <option key={x.slug} value={x.slug}>
                  {x.name}
                  {x.status !== 'active' ? ` (${x.status.replace(/_/g, ' ')})` : ''}
                  {x.isSandbox ? ' [sandbox]' : ''}
                </option>
              ))}
          </select>
        </div>
        <nav className="nav" aria-label="Tournament">
          <NavLink to={`/t/${t.slug}`} end>
            Overview
          </NavLink>
          <NavLink to={`/t/${t.slug}/standings`}>Standings</NavLink>
          <NavLink to={`/t/${t.slug}/fixtures`}>Fixtures</NavLink>
          {hasPlayoffs && <NavLink to={`/t/${t.slug}/playoffs`}>Playoffs</NavLink>}
          {['active', 'paused', 'scheduled'].includes(t.status) && <NavLink to={`/t/${t.slug}/live`}>Live Centre</NavLink>}
          {(t.config?.teamSize ?? 1) > 1 && <NavLink to={`/t/${t.slug}/draw`}>Team draw</NavLink>}
          <NavLink to={`/t/${t.slug}/rules`}>Rules</NavLink>
        </nav>
      </div>
    </div>
  );
}
