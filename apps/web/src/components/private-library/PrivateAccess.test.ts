import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';

const state = vi.hoisted(() => ({ authenticated: false, systemStatus: 401 }));

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<object>(),
  useSyncExternalStore: () => 'http://localhost:3000',
}));
vi.mock('../../lib/hooks', () => ({
  useAuthStatus: () => ({
    data: {
      mode: 'session', authenticated: state.authenticated,
      user: state.authenticated ? { id: 'fixture-user' } : null,
    },
    isLoading: false, mutate: vi.fn(),
  }),
  useSystemInfo: () => ({
    error: new ApiError(state.systemStatus, 'FIXTURE_ERROR', 'do not show this diagnostic'),
    isLoading: false, mutate: vi.fn(),
  }),
}));

import { PrivateAccess } from './PrivateAccess';

function render(children: () => ReactNode) {
  return renderToStaticMarkup(createElement(PrivateAccess, { children }));
}

describe('private access when system info requires authentication', () => {
  it('offers an explicit Sign in action when the session is logged out and system info returns 401', () => {
    state.authenticated = false;
    state.systemStatus = 401;
    const children = vi.fn();
    const html = render(children);

    expect(html).toMatch(/href="\/login"[^>]*>Sign in<\/a>/);
    expect(html).not.toContain('Could not verify private library access');
    expect(children).not.toHaveBeenCalled();
  });

  it('keeps configuration errors retryable for an authenticated session', () => {
    state.authenticated = true;
    state.systemStatus = 503;
    const children = vi.fn();
    const html = render(children);

    expect(html).toContain('Could not verify private library access');
    expect(html).toContain('Check access again');
    expect(html).not.toContain('do not show this diagnostic');
    expect(children).not.toHaveBeenCalled();
  });

  it('still identifies a non-authentication configuration error while offering sign in', () => {
    state.authenticated = false;
    state.systemStatus = 503;
    const html = render(vi.fn());
    expect(html).toMatch(/href="\/login"[^>]*>Sign in<\/a>/);
    expect(html).toContain('Could not verify private library access');
  });
});
