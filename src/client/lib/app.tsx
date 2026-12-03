import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, useApi } from './api';
import type { MeResponse, TournamentSummary } from './types';
import { applyTheme, mergeTheme } from './theme';
import { setUserTz } from './format';
import type { ThemeTokens } from '../../shared/defaults';

interface Site {
  theme: ThemeTokens;
  community: { name: string; access_mode: string };
  terms: string;
}

interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

interface AppCtx {
  me: MeResponse | null;
  site: Site | null;
  reloadMe: () => Promise<void>;
  reloadSite: () => Promise<void>;
  tournaments: TournamentSummary[];
  reloadTournaments: () => void;
  currentSlug: string | null;
  setCurrentSlug: (s: string | null) => void;
  toast: (text: string, kind?: 'info' | 'error') => void;
  isRole: (r: 'admin' | 'moderator' | 'owner' | 'player') => boolean;
  setThemeOverride: (t: Partial<ThemeTokens> | null) => void;
}

const Ctx = createContext<AppCtx>(null as never);
export const useApp = () => useContext(Ctx);

const RANK = { spectator: 0, player: 1, moderator: 2, admin: 3, owner: 4 } as const;

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [site, setSite] = useState<Site | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [override, setThemeOverride] = useState<Partial<ThemeTokens> | null>(null);
  const [currentSlug, setSlug] = useState<string | null>(() => localStorage.getItem('tournament'));
  const signedIn = !!me?.user || me?.accessMode === 'public_view';
  const tList = useApi<{ tournaments: TournamentSummary[] }>(signedIn ? '/api/tournaments' : null);

  const reloadMe = useCallback(async () => {
    const m = await api<MeResponse>('/api/auth/me');
    setMe(m);
    if (m.user) setUserTz(m.user.timezone);
  }, []);
  const reloadSite = useCallback(async () => {
    setSite(await api<Site>('/api/site'));
  }, []);
  useEffect(() => {
    void reloadMe();
    void reloadSite();
  }, [reloadMe, reloadSite]);

  useEffect(() => {
    if (site) applyTheme(mergeTheme(site.theme, override));
    if (site) document.title = site.theme.siteName;
  }, [site, override]);

  const setCurrentSlug = (s: string | null) => {
    setSlug(s);
    if (s) localStorage.setItem('tournament', s);
  };
  const tournaments = tList.data?.tournaments ?? [];
  // Default selection: an active tournament, else the most recent.
  useEffect(() => {
    if (!tournaments.length) return;
    if (!currentSlug || !tournaments.some((t) => t.slug === currentSlug)) setCurrentSlug((tournaments.find((t) => t.status === 'active' && !t.isSandbox) ?? tournaments[0]).slug);
  }, [tournaments, currentSlug]);

  const toast = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 4000);
  }, []);

  const value = useMemo<AppCtx>(
    () => ({
      me,
      site,
      reloadMe,
      reloadSite,
      tournaments,
      reloadTournaments: tList.reload,
      currentSlug,
      setCurrentSlug,
      toast,
      isRole: (r) => !!me?.user && RANK[me.user.role] >= RANK[r],
      setThemeOverride,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [me, site, tournaments, currentSlug, toast],
  );
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
