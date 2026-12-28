'use client';

import { Notifications } from './Notifications';
import {
  Activity,
  BookOpen,
  ChartCandlestick,
  FlaskConical,
  LayoutDashboard,
  Menu,
  Radio,
  Settings,
  ShieldCheck,
  Target,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useAuthStatus, useHealth, type AuthStatusResponse } from '@/lib/hooks';
import { signedOut } from '../lib/mt5';
import { api } from '../lib/api';

export const sections = [
  { label: 'Home', icon: LayoutDashboard, links: [['/', 'Overview']] },
  {
    label: 'Markets',
    icon: ChartCandlestick,
    links: [
      ['/markets', 'Charts'],
      ['/calendar', 'Calendar'],
      ['/news', 'News'],
    ],
  },
  {
    label: 'Research',
    icon: FlaskConical,
    links: [
      ['/analysis', 'Analysis'],
      ['/copilot', 'Copilot'],
      ['/backtests', 'Backtests'],
      ['/knowledge', 'Private library'],
    ],
  },
  {
    label: 'Practice',
    icon: Target,
    links: [
      ['/planner', 'Planner'],
      ['/paper', 'Paper trading'],
      ['/tasks', 'Tasks'],
    ],
  },
  { label: 'Journal', icon: BookOpen, links: [['/journal', 'Journal']] },
  { label: 'MT5', icon: Radio, links: [['/mt5', 'MT5 connections']] },
  { label: 'Settings', icon: Settings, links: [['/settings', 'Settings']] },
] as const;

export async function signOutSession(
  navigate: (url: string) => void = (url) => window.location.assign(url),
): Promise<void> {
  await api.post('/api/v1/auth/logout');
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(signedOut));
  navigate('/login');
}

export function SessionControls({
  auth,
  pathname,
}: {
  auth: AuthStatusResponse | undefined;
  pathname: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);
  if (!auth || auth.mode !== 'session') return null;
  if (!auth.authenticated) {
    return pathname === '/login' ? null : (
      <Link className="btn btn-ghost" href="/login">
        Sign in
      </Link>
    );
  }

  async function signOut() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(false);
    try {
      await signOutSession();
    } catch {
      setError(true);
      setPending(false);
      inFlight.current = false;
    }
  }

  return (
    <>
      <button className="btn btn-ghost" type="button" disabled={pending} onClick={signOut}>
        {pending ? 'Signing out…' : 'Sign out'}
      </button>
      {error ? (
        <span className="error-text" role="alert">
          Sign-out failed. Try again.
        </span>
      ) : null}
    </>
  );
}

function Clock() {
  const [stamp, setStamp] = useState('');
  useEffect(() => {
    const tick = () =>
      setStamp(
        new Date().toLocaleTimeString('en-GB', {
          timeZone: 'Africa/Harare',
          hour: '2-digit',
          minute: '2-digit',
        }),
      );
    tick();
    const id = setInterval(tick, 10000);
    return () => clearInterval(id);
  }, []);
  return <span className="desk-clock">{stamp && stamp + ' CAT'}</span>;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { data: auth } = useAuthStatus();
  const { data: health, error } = useHealth();
  const menu = useRef<HTMLDialogElement>(null);
  const isCurrent = (url: string) => path === url || (url !== '/' && path.startsWith(url + '/'));
  const current = sections.find((s) => s.links.some(([url]) => isCurrent(url)));
  useEffect(() => {
    menu.current?.close();
  }, [path]);
  if (path === '/login') return <main>{children}</main>;
  const brand = (
    <Link href="/" className="desk-brand" onClick={() => menu.current?.close()}>
      <span>
        <Activity size={23} strokeWidth={2.6} />
      </span>
      ATC
    </Link>
  );
  const account = (
    <div className="desk-account">
      {auth?.user && <strong>{auth.user.username}</strong>}
      <SessionControls auth={auth} pathname={path} />
    </div>
  );
  function navigation(start: number, end: number) {
    return sections.slice(start, end).map(({ icon: Icon, label, links }) => (
      <Link
        key={label}
        href={links[0][0]}
        aria-current={current?.label === label ? 'location' : undefined}
      >
        <Icon size={19} strokeWidth={1.75} />
        {label}
      </Link>
    ));
  }
  return (
    <div className="desk">
      <a className="skip-nav" href="#workspace">
        Skip navigation
      </a>
      <aside className="desk-rail">
        {brand}
        <nav aria-label="Main navigation">{navigation(0, 5)}</nav>
        <nav aria-label="Tools">{navigation(5, 7)}</nav>
        {account}
      </aside>
      <div className="desk-main">
        <header className="desk-head">
          <button
            className="desk-menu"
            type="button"
            aria-label="Open navigation"
            aria-haspopup="dialog"
            onClick={() => menu.current?.showModal()}
          >
            <Menu size={21} />
          </button>
          <h1>{current?.label === 'Home' ? 'Overview' : (current?.label ?? 'Workspace')}</h1>
          <Clock />
          {auth?.mode === 'session' && auth.authenticated && auth.user && (
            <Notifications owner={auth.user.id} key={auth.user.id} path={path} />
          )}
          <Link href="/settings" className="desk-status">
            <i data-state={error ? 'error' : (health?.status ?? 'pending')} />
            {error
              ? 'API offline'
              : !health
                ? 'Checking'
                : health.status === 'ok'
                  ? 'API online'
                  : 'Degraded'}
          </Link>
          <span className="desk-mode" title="Live trading disabled">
            <ShieldCheck size={15} />
            Research only
          </span>
        </header>
        {auth?.warning && (
          <div className="banner warning" role="status">
            {auth.warning}
          </div>
        )}
        <main id="workspace" className="desk-content" tabIndex={-1}>
          {current && current.links.length > 1 && (
            <nav className="desk-tabs" aria-label={current.label}>
              {current.links.map(([url, label]) => (
                <Link key={url} href={url} aria-current={isCurrent(url) ? 'page' : undefined}>
                  {label}
                </Link>
              ))}
            </nav>
          )}
          {children}
        </main>
      </div>
      <nav className="desk-dock" aria-label="Mobile navigation">
        {navigation(0, 5)}
      </nav>
      <dialog className="desk-dialog" ref={menu} aria-label="Workspace navigation">
        <div>
          {brand}
          <button
            className="desk-menu"
            type="button"
            aria-label="Close navigation"
            onClick={() => menu.current?.close()}
          >
            <X size={21} />
          </button>
        </div>
        <nav aria-label="All pages">
          {sections.map((s) => (
            <div key={s.label}>
              {s.links.length > 1 && <strong>{s.label}</strong>}
              {s.links.map(([url, label]) => (
                <Link
                  key={url}
                  href={url}
                  aria-current={isCurrent(url) ? 'page' : undefined}
                  onClick={() => menu.current?.close()}
                >
                  {label}
                </Link>
              ))}
            </div>
          ))}
        </nav>
        {account}
      </dialog>
    </div>
  );
}
