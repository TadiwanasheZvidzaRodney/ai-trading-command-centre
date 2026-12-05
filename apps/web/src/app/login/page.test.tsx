import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from './page';

const state = vi.hoisted(() => ({
  auth: {
    data: undefined as { mode: 'session' | 'disabled' } | undefined,
    error: undefined as Error | undefined,
  },
}));

vi.mock('@/lib/hooks', () => ({ useAuthStatus: () => state.auth }));
vi.mock('@/lib/api', async () => import('../../lib/api'));

beforeEach(() => {
  state.auth.data = undefined;
  state.auth.error = undefined;
});

describe('login status', () => {
  it('does not present a credential form when the authentication service cannot be reached', () => {
    state.auth.error = new TypeError('Failed to fetch');
    const html = renderToStaticMarkup(createElement(LoginPage));
    expect(html).toContain('role="alert"');
    expect(html).toContain('authentication service');
    expect(html).not.toContain('type="password"');
  });

  it('waits for authentication status before presenting sign-in', () => {
    const html = renderToStaticMarkup(createElement(LoginPage));
    expect(html).toContain('role="status"');
    expect(html).not.toContain('type="password"');
  });

  it('presents the sign-in form when session authentication is enabled', () => {
    state.auth.data = { mode: 'session' };
    const html = renderToStaticMarkup(createElement(LoginPage));
    expect(html).toContain('type="password"');
    expect(html).toContain('Sign in');
  });
});
