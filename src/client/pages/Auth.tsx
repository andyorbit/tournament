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

export function Login() {
  const { me, reloadMe, site } = useApp();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'password' | 'link'>('password');
  const [sent, setSent] = useState<string | null>(null);
  const s = useSubmit();
  const next = params.get('next')?.startsWith('/') && !params.get('next')?.startsWith('//') ? params.get('next')! : '/dashboard';
  useEffect(() => {
    if (me?.user) nav(next, { replace: true });
  }, [me, nav, next]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      if (mode === 'password') {
        await api('/api/auth/login', { body: { email, password } });
        await reloadMe();
      } else {
        const r = await api<{ message: string }>('/api/auth/magic', { body: { email } });
        setSent(r.message);
      }
    });
  };
  return (
    <AuthFrame title="Sign in" kicker={site?.community.name}>
      {params.get('error') && <div className="notice bad" style={{ marginBottom: '1rem' }}>{params.get('error')}</div>}
      {me?.providers.discord && (
        <>
          <a className="btn block" href={`/api/auth/discord/start?mode=login`} style={{ background: '#5865F2', color: '#fff', borderColor: '#5865F2' }}>
            Continue with Discord
          </a>
          <div className="center small muted" style={{ margin: '1rem 0' }}>
            or
          </div>
        </>
      )}
      {me?.providers.email && (
        <div className="segmented" style={{ marginBottom: '1rem', width: '100%' }} role="group" aria-label="Sign-in method">
          <button type="button" style={{ flex: 1 }} aria-pressed={mode === 'password'} onClick={() => setMode('password')}>
            Password
          </button>
          <button type="button" style={{ flex: 1 }} aria-pressed={mode === 'link'} onClick={() => setMode('link')}>
            Email me a link
          </button>
        </div>
      )}
      {sent ? (
        <div className="notice">{sent}</div>
      ) : (
        <form onSubmit={submit}>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {mode === 'password' && (
            <div className="field">
              <label htmlFor="pw">Password</label>
              <input id="pw" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
          )}
          {s.error && <div className="notice bad" role="alert" style={{ marginBottom: '1rem' }}>{s.error}</div>}
          <button className="btn primary block lg" disabled={s.busy}>
            {s.busy ? 'Signing in…' : mode === 'password' ? 'Enter' : 'Send link'}
          </button>
        </form>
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

export function Invite() {
  const { token } = useParams();
  const { me, reloadMe } = useApp();
  const nav = useNavigate();
  const [info, setInfo] = useState<{ emailRestricted: boolean; tournament: string | null; playerName: string | null; role: string; discord: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState({ displayName: '', email: '', password: '' });
  const s = useSubmit();
  useEffect(() => {
    api<typeof info>('/api/auth/invite/inspect', { body: { token } })
      .then((i) => {
        setInfo(i);
        if (i?.playerName) setF((x) => ({ ...x, displayName: i.playerName! }));
      })
      .catch((e) => setErr(e.message));
  }, [token]);
  if (err)
    return (
      <AuthFrame title="Invitation">
        <div className="notice bad">{err}</div>
      </AuthFrame>
    );
  if (!info) return <AuthFrame title="Invitation">…</AuthFrame>;
  if (me?.user)
    return (
      <AuthFrame title="Join" kicker="Invitation">
        <p>{info.tournament ? `You've been invited to ${info.tournament}.` : 'You are already a member.'}</p>
        {s.error && <div className="notice bad">{s.error}</div>}
        {info.tournament && (
          <button className="btn primary block" onClick={() => s.run(async () => { await api('/api/auth/invite/accept', { body: { token } }); nav('/dashboard'); })}>
            Join {info.tournament}
          </button>
        )}
      </AuthFrame>
    );
  return (
    <AuthFrame title="You are summoned" kicker={info.tournament ? `Invitation · ${info.tournament}` : 'Invitation'}>
      {info.playerName && <p className="center">This invitation claims the player record <strong>{info.playerName}</strong>.</p>}
      {info.discord && (
        <>
          <a className="btn block" href={`/api/auth/discord/start?mode=login&invite=${encodeURIComponent(token!)}`} style={{ background: '#5865F2', color: '#fff', borderColor: '#5865F2' }}>
            Join with Discord
          </a>
          <div className="center small muted" style={{ margin: '1rem 0' }}>
            or create a password
          </div>
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void s.run(async () => {
            await api('/api/auth/invite/redeem', { body: { token, ...f } });
            await reloadMe();
            nav('/profile?welcome=1');
          });
        }}
      >
        <div className="field">
          <label htmlFor="dn">Display name</label>
          <input id="dn" type="text" required maxLength={40} value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="em">Email</label>
          <input id="em" type="email" required autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          {info.emailRestricted && <div className="hint">This invitation is for a specific email address.</div>}
        </div>
        <div className="field">
          <label htmlFor="pw">Password</label>
          <input id="pw" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
          <div className="hint">At least 10 characters.</div>
        </div>
        {s.error && <div className="notice bad" role="alert" style={{ marginBottom: '1rem' }}>{s.error}</div>}
        <button className="btn primary block lg" disabled={s.busy}>
          Join the community
        </button>
      </form>
    </AuthFrame>
  );
}

/** Opening the emailed link does nothing until the button is pressed (safe against link prefetchers). */
export function MagicLogin() {
  const [params] = useSearchParams();
  const { reloadMe } = useApp();
  const nav = useNavigate();
  const s = useSubmit();
  return (
    <AuthFrame title="Sign in">
      {s.error && <div className="notice bad" style={{ marginBottom: '1rem' }}>{s.error}</div>}
      <button className="btn primary block lg" disabled={s.busy} onClick={() => s.run(async () => { await api('/api/auth/magic/consume', { body: { token: params.get('token') } }); await reloadMe(); nav('/dashboard'); })}>
        Continue to sign in
      </button>
    </AuthFrame>
  );
}

export function VerifyEmail() {
  const [params] = useSearchParams();
  const { reloadMe } = useApp();
  const [done, setDone] = useState(false);
  const s = useSubmit();
  return (
    <AuthFrame title="Verify email">
      {done ? (
        <div className="notice">Your email address is verified. <Link to="/profile">Back to your profile</Link></div>
      ) : (
        <>
          {s.error && <div className="notice bad" style={{ marginBottom: '1rem' }}>{s.error}</div>}
          <button className="btn primary block lg" disabled={s.busy} onClick={() => s.run(async () => { await api('/api/auth/verify-email/confirm', { body: { token: params.get('token') } }); await reloadMe(); setDone(true); })}>
            Confirm my email address
          </button>
        </>
      )}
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
