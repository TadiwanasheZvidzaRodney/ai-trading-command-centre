import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ error: null as string | null }));

vi.mock('@/lib/hooks', () => ({
  useCalendar: () => ({
    data: {
      events: [],
      provider: { id: 'forexfactory', displayName: 'Calendar', quality: 'reference' },
      weekStart: '2026-11-29T00:00:00.000Z',
      weekEnd: '2026-12-06T00:00:00.000Z',
      fetchedAt: '2026-11-30T12:00:00.000Z',
      cached: true,
      skippedCount: 0,
      error: state.error,
      notes: [],
    },
    isLoading: false,
    error: null,
    mutate: vi.fn(),
  }),
  useProviders: () => ({ data: { providers: [] }, mutate: vi.fn() }),
}));

vi.mock('@/lib/intelligence', () => ({ refreshCalendar: vi.fn() }));

import CalendarPage from './page';

describe('calendar feed status', () => {
  beforeEach(() => {
    state.error = null;
  });

  it('does not present a provider failure as an event-free week', () => {
    state.error = 'Calendar provider returned HTTP 429';
    const html = renderToStaticMarkup(createElement(CalendarPage));

    expect(html).toContain('HTTP 429');
    expect(html).toContain('Feed unavailable');
    expect(html).not.toContain('No events</p>');
  });

  it('retains the empty-week state when the feed is healthy', () => {
    const html = renderToStaticMarkup(createElement(CalendarPage));

    expect(html).toContain('No events</p>');
    expect(html).not.toContain('Feed unavailable');
  });
});
