import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { AppShell, SessionControls, signOutSession } from './AppShell';

vi.mock('@/lib/hooks', () => ({
  useAuthStatus: () => ({ data: undefined }),
  useHealth: () => ({ data: undefined }),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/knowledge' }));

afterEach(() => vi.restoreAllMocks());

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
