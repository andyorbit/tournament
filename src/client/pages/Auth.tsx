import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/app';
import { artUrl } from '../lib/theme';
import { Markdown } from '../components/ui';

function AuthFrame({ title, children, kicker }: { title: string; children: ReactNode; kicker?: string }) {
  const { site } = useApp();
  return (
    <div className="hero" style={{ minHeight: 'calc(100vh - 64px)', alignItems: 'center' }}>
      <div className="art" style={{ backgroundImage: `url(${artUrl(site?.theme.heroArt)})` }} />
      <div className="shell" style={{ display: 'grid', placeItems: 'center', padding: '3rem 1rem' }}>
        <div className="plate" style={{ width: 'min(440px, 100%)', padding: '2rem' }}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '0.75rem' }}>
            <img src={artUrl(site?.theme.logo ?? 'art:crest')} alt="" width={64} height={64} />
          </div>
          {kicker && <div className="ui small gold center">{kicker}</div>}
          <h1 className="center" style={{ fontSize: '1.8rem', textTransform: 'uppercase' }}>
            {title}
          </h1>
          {children}
        </div>
      </div>
    </div>
  );
}

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      const d = (e as ApiError).details as { path: string; message: string }[] | undefined;
      setError(Array.isArray(d) && d[0]?.message ? `${(e as Error).message}: ${d.map((x) => `${x.path} — ${x.message}`).join('; ')}` : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function DiscordButton({ href, children, disabled }: { href: string; children: ReactNode; disabled?: boolean }) {
  const style = { background: '#5865F2', color: '#fff', borderColor: '#5865F2' };
  return disabled ? (
    <button className="btn block lg" style={style} disabled>
      {children}
    </button>
  ) : (
    <a className="btn block lg" href={href} style={style}>
      {children}
    </a>
  );
}

export function Login() {
  const { me, reloadMe, site } = useApp();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const s = useSubmit();
  const next = params.get('next')?.startsWith('/') && !params.get('next')?.startsWith('//') ? params.get('next')! : '/dashboard';
  useEffect(() => {
    if (me?.user) nav(next, { replace: true });
  }, [me, nav, next]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      await api('/api/auth/login', { body: { email, password } });
      await reloadMe();
    });
  };
  const form = (
    <form onSubmit={submit} style={{ marginTop: '0.75rem' }}>
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="pw">Password</label>
        <input id="pw" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      {s.error && <div className="notice bad" role="alert" style={{ marginBottom: '1rem' }}>{s.error}</div>}
      <button className="btn block" disabled={s.busy}>
        {s.busy ? 'Signing in…' : 'Sign in with password'}
      </button>
    </form>
  );
  // Password sign-in disappears once every member has linked Discord. /login?password=1 still shows it.
  const showForm = me?.providers.password || params.has('password');
  return (
    <AuthFrame title="Sign in" kicker={site?.community.name}>
      {params.get('error') && <div className="notice bad" role="alert" style={{ marginBottom: '1rem' }}>{params.get('error')}</div>}
      {me?.providers.discord ? (
        <>
          <DiscordButton href={`/api/auth/discord/start?mode=login&next=${encodeURIComponent(next)}`}>Continue with Discord</DiscordButton>
          {showForm && (
            <details style={{ marginTop: '1.25rem' }} open={!!params.get('error') || params.has('password')}>
              <summary className="small">Haven't linked Discord yet? Use your password</summary>
              {form}
            </details>
          )}
        </>
      ) : (
        form
      )}
      <p className="small muted center" style={{ marginTop: '1.25rem' }}>
        Membership is by invitation. Ask the organiser for an invite link.
      </p>
    </AuthFrame>
  );
}

export function Setup() {
  const { me, reloadMe } = useApp();
  const nav = useNavigate();
  const [f, setF] = useState({ token: '', displayName: '', email: '', password: '' });
  const s = useSubmit();
  if (me && !me.needsSetup)
    return (
      <AuthFrame title="Already set up">
        <p className="center">
          <Link to="/login">Sign in</Link>
        </p>
      </AuthFrame>
    );
  return (
    <AuthFrame title="Forge your community" kicker="First-time setup">
      <p className="small muted">Create the owner account. You need the one-time setup token configured as the <code>BOOTSTRAP_TOKEN</code> secret (see the README).</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void s.run(async () => {
            await api('/api/auth/setup', { body: f });
            await reloadMe();
            nav('/admin');
          });
        }}
      >
        {(
          [
            ['token', 'Setup token', 'password', 'off'],
            ['displayName', 'Your display name', 'text', 'nickname'],
            ['email', 'Email', 'email', 'email'],
            ['password', 'Password (10+ characters)', 'password', 'new-password'],
          ] as const
        ).map(([k, label, type, ac]) => (
          <div className="field" key={k}>
            <label htmlFor={k}>{label}</label>
            <input id={k} type={type} autoComplete={ac} required value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} minLength={k === 'password' ? 10 : undefined} />
          </div>
        ))}
        {s.error && <div className="notice bad" role="alert" style={{ marginBottom: '1rem' }}>{s.error}</div>}
        <button className="btn primary block lg" disabled={s.busy}>
          Create owner account
        </button>
      </form>
    </AuthFrame>
  );
}

interface InviteInfo {
  tournament: string | null;
  playerName: string | null;
  role: string;
  discord: boolean;
  games: { id: string; name: string }[];
}

export function Invite() {
  const { token } = useParams();
  const { me } = useApp();
  const nav = useNavigate();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [games, setGames] = useState<string[]>([]);
  const s = useSubmit();
  useEffect(() => {
    api<InviteInfo>('/api/auth/invite/inspect', { body: { token } })
      .then((i) => {
        setInfo(i);
        // With a single game there is nothing to decide, so it starts ticked.
        if (i.games.length === 1) setGames([i.games[0].id]);
      })
      .catch((e) => setErr(e.message));
  }, [token]);
  if (err)
    return (
      <AuthFrame title="Invitation">
        <div className="notice bad">{err}</div>
        {me?.user && (
          <p className="center" style={{ marginTop: '1rem' }}>
            <Link to="/dashboard">Go to my dashboard</Link>
          </p>
        )}
      </AuthFrame>
    );
  if (!info) return <AuthFrame title="Invitation">…</AuthFrame>;
  if (me?.user)
    return (
      <AuthFrame title={info.tournament ? 'Join' : 'Already a member'} kicker="Invitation">
        {info.playerName ? (
          <p>This link is for a new member to claim the player record <strong>{info.playerName}</strong>. You're signed in as {me.user.displayName}, so there's nothing for you to do here.</p>
        ) : info.tournament ? (
          <p>{me.user.displayName}, you've been invited to {info.tournament}.</p>
        ) : (
          <p>You're signed in as {me.user.displayName}. This link is for people who don't have an account yet, so there's nothing for you to do here.</p>
        )}
        {s.error && <div className="notice bad" role="alert" style={{ marginBottom: '1rem' }}>{s.error}</div>}
        {info.tournament && !info.playerName ? (
          <button
            className="btn primary block"
            disabled={s.busy}
            onClick={() =>
              s.run(async () => {
                const r = await api<{ slug: string | null; joined: string | null; problem: string | null }>('/api/auth/invite/accept', { body: { token } });
                if (r.problem) throw new Error(r.problem);
                nav(r.slug ? `/t/${r.slug}` : `/dashboard?joined=${encodeURIComponent(r.joined ?? '')}`);
              })
            }
          >
            Join {info.tournament}
          </button>
        ) : (
          <Link className="btn block" to="/tournaments">
            See the tournaments
          </Link>
        )}
      </AuthFrame>
    );
  const asksGames = info.role !== 'spectator' && info.games.length > 0;
  const start = `/api/auth/discord/start?mode=login&invite=${encodeURIComponent(token!)}${asksGames ? `&games=${encodeURIComponent(games.join(','))}` : ''}`;
  return (
    <AuthFrame title="You are summoned" kicker={info.tournament ? `Invitation · ${info.tournament}` : 'Invitation'}>
      {info.playerName && <p className="center">This invitation claims the player record <strong>{info.playerName}</strong>.</p>}
      <p className="center">{info.tournament ? `Sign up with Discord and you're entered in ${info.tournament}.` : "Sign up with Discord. You'll be invited when a tournament you can play in starts."}</p>
      {asksGames && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 1.25rem' }}>
          <legend className="ui small muted">Which games do you want to compete in?</legend>
          {info.games.map((g) => (
            <label key={g.id} className="check" style={{ marginTop: 8 }}>
              <input type="checkbox" checked={games.includes(g.id)} onChange={(e) => setGames(e.target.checked ? [...games, g.id] : games.filter((x) => x !== g.id))} />
              {g.name}
            </label>
          ))}
          {!games.length && <div className="hint">Choose at least one game to continue.</div>}
        </fieldset>
      )}
      {info.discord ? (
        <DiscordButton href={start} disabled={asksGames && !games.length}>Join with Discord</DiscordButton>
      ) : (
        <div className="notice bad">Discord sign-in isn't set up on this site yet, so new members can't join. Tell the organiser.</div>
      )}
      <p className="small muted center" style={{ marginTop: '1.25rem' }}>
        Already a member? <Link to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>Sign in</Link>
      </p>
    </AuthFrame>
  );
}

export function Privacy() {
  const { site } = useApp();
  return (
    <div className="shell page" style={{ maxWidth: 820 }}>
      <h1>Privacy & community terms</h1>
      <div className="plate">
        <Markdown text={site?.terms || 'No terms have been published yet.'} />
      </div>
    </div>
  );
}
