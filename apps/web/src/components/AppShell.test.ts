import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { AppShell, SessionControls, signOutSession, sections } from './AppShell';

vi.mock('@/lib/hooks', () => ({
  useAuthStatus: () => ({ data: undefined }),
  useHealth: () => ({ data: undefined }),
}));
const route = vi.hoisted(() => ({ path: '/knowledge' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.path }));

afterEach(() => {
  route.path = '/knowledge';
  vi.restoreAllMocks();
});

describe('workspace navigation', () => {
  it('keeps every destination in one group with five primary links', () => {
    const paths = sections.flatMap(s => s.links.map(([href]) => href));
    expect(paths.sort()).toEqual([
      '/', '/markets', '/calendar', '/news', '/analysis', '/copilot', '/knowledge',
      '/backtests', '/planner', '/tasks', '/paper', '/mt5', '/journal', '/settings',
    ].sort());
    const html = renderToStaticMarkup(createElement(AppShell, null, 'workspace'));
    const dock = html.split('aria-label="Mobile navigation"')[1]?.split('</nav>')[0];
    expect(dock?.match(/href="[^"]+"/g)).toEqual([
      'href="/"', 'href="/markets"', 'href="/analysis"', 'href="/planner"', 'href="/journal"',
    ]);
    expect(html).toContain('<h1>Research</h1>');
    expect(html).toContain('aria-current="page"');
  });

  it('keeps the Strategy Lab inside the existing Research / Backtests tab', () => {
    route.path='/backtests/strategy-lab';
    const html=renderToStaticMarkup(createElement(AppShell,null,'strategy lab'));
    expect(html).toContain('<h1>Research</h1>');
    expect(html).toContain('aria-current="page" href="/backtests"');
  });

  it('keeps the trading shell off the login screen', () => {
    route.path = '/login';
    expect(renderToStaticMarkup(createElement(AppShell, null, 'login form')))
      .toBe('<main>login form</main>');
  });
});

describe('session controls', () => {
  it('makes the private library reachable through site navigation', () => {
    const html = renderToStaticMarkup(createElement(AppShell, null, 'workspace'));
    expect(html).toContain('href="/knowledge"');
    expect(html).toContain('Private library');
  });

  it('offers sign-in or sign-out only when session authentication is enabled', () => {
    expect(SessionControls).toBeTypeOf('function');
    const render = (mode: 'session' | 'disabled', authenticated: boolean, pathname = '/') =>
      renderToStaticMarkup(createElement(SessionControls, {
        auth: { mode, authenticated, user: authenticated ? { id: 'id', username: 'owner' } : null,
          csrfToken: 'synthetic', warning: null },
        pathname,
      }));
    expect(render('session', false)).toContain('Sign in');
    expect(render('session', true)).toContain('Sign out');
    expect(render('disabled', true)).not.toContain('Sign out');
    expect(render('session', false, '/login')).not.toContain('Sign in');
  });

  it('clears the page only after the server confirms sign-out', async () => {
    expect(signOutSession).toBeTypeOf('function');
    const navigate = vi.fn();
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: true });
    await expect(signOutSession(navigate)).rejects.toThrow('offline');
    expect(navigate).not.toHaveBeenCalled();
    await signOutSession(navigate);
    expect(post).toHaveBeenLastCalledWith('/api/v1/auth/logout');
    expect(navigate).toHaveBeenCalledWith('/login');
  });
});
