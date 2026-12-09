import { StrictMode, Suspense, lazy, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ResultCardPoster } from './components/ResultCardPoster';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import '@fontsource/cinzel/400.css';
import '@fontsource/cinzel/700.css';
import '@fontsource/cinzel/900.css';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import './styles/app.css';
import { AppProvider, useApp } from './lib/app';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import Home from './pages/Home';
import Dashboard from './pages/Dashboard';
import { Login, Setup, Invite, MagicLogin, VerifyEmail, Privacy } from './pages/Auth';
import { TournamentHome, Standings, Fixtures, Playoffs, Rules, TournamentList } from './pages/Tournament';
import Live from './pages/Live';
import TeamDraw from './pages/TeamDraw';
import MatchPage from './pages/Match';
import { PlayersList, PlayerPage } from './pages/Players';
import Profile from './pages/Profile';
import { Archive, HallOfFame, Community } from './pages/Community';
import Notifications from './pages/Notifications';

const Admin = lazy(() => import('./pages/admin/Admin'));

function ScrollTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
    document.getElementById('main')?.focus({ preventScroll: true });
  }, [pathname]);
  return null;
}

function Gate({ children }: { children: ReactNode }) {
  const { me, site } = useApp();
  const loc = useLocation();
  if (!me || !site) return <Loading />;
  const open = ['/login', '/setup', '/privacy', '/verify-email'].some((p) => loc.pathname.startsWith(p)) || loc.pathname.startsWith('/invite/') || loc.pathname.startsWith('/login/');
  if (me.needsSetup && loc.pathname !== '/setup') return <Navigate to="/setup" replace />;
  if (!me.user && me.accessMode === 'private' && !open) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

function Current({ page }: { page: string }) {
  const { currentSlug, tournaments } = useApp();
  if (!tournaments.length) return <Navigate to="/tournaments" replace />;
  return <Navigate to={`/t/${currentSlug ?? tournaments[0].slug}/${page}`} replace />;
}

function App() {
  return (
    <BrowserRouter>
      <ScrollTop />
      <Gate>
        <Layout>
          <ResultCardPoster />
          <Suspense fallback={<Loading />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/tournaments" element={<TournamentList />} />
              <Route path="/t/:slug" element={<TournamentHome />} />
              <Route path="/t/:slug/standings" element={<Standings />} />
              <Route path="/t/:slug/fixtures" element={<Fixtures />} />
              <Route path="/t/:slug/playoffs" element={<Playoffs />} />
              <Route path="/t/:slug/live" element={<Live />} />
              <Route path="/t/:slug/draw" element={<TeamDraw />} />
              <Route path="/t/:slug/rules" element={<Rules />} />
              <Route path="/standings" element={<Current page="standings" />} />
              <Route path="/fixtures" element={<Current page="fixtures" />} />
              <Route path="/playoffs" element={<Current page="playoffs" />} />
              <Route path="/live" element={<Current page="live" />} />
              <Route path="/matches/:id" element={<MatchPage />} />
              <Route path="/players" element={<PlayersList />} />
              <Route path="/players/:id" element={<PlayerPage />} />
              <Route path="/profile" element={<Profile />} />
              <Route path="/archive" element={<Archive />} />
              <Route path="/hall-of-fame" element={<HallOfFame />} />
              <Route path="/community" element={<Community />} />
              <Route path="/notifications" element={<Notifications />} />
              <Route path="/login" element={<Login />} />
              <Route path="/login/magic" element={<MagicLogin />} />
              <Route path="/verify-email" element={<VerifyEmail />} />
              <Route path="/setup" element={<Setup />} />
              <Route path="/invite/:token" element={<Invite />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/admin/*" element={<Admin />} />
              <Route path="*" element={<div className="shell state"><h2>Page not found</h2><a href="/">Go home</a></div>} />
            </Routes>
          </Suspense>
        </Layout>
      </Gate>
    </BrowserRouter>
  );
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'activated' && navigator.serviceWorker.controller) location.reload();
      });
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
);
