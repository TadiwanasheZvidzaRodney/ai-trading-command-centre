import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PaperAnalyticsResponse } from '../lib/hooks';
import { AnalyticsMetrics } from './AnalyticsMetrics';
import { PerformanceCharts } from './PerformanceCharts';
import { PaperAccountHeader } from './PaperAccountHeader';

function analytics(overrides: Partial<PaperAnalyticsResponse> = {}): PaperAnalyticsResponse {
  return {
    totalTrades: 0,
    openTrades: 0,
    closedTrades: 0,
    wins: 0,
    losses: 0,
    breakeven: 0,
    legacyTrades: 0,
    winRate: 0,
    profitFactor: null,
    expectancy: 0,
    maxDD: 0,
    totalRealizedPnL: 0,
    accountBalance: 10_000,
    equity: 10_000,
    timestamp: '2026-11-20T12:00:00.000Z',
    ...overrides,
  };
}

describe('nullable paper analytics', () => {
  it('does not misclassify breakeven trades as losses', () => {
    const html = renderToStaticMarkup(
      createElement(PerformanceCharts, {
        analytics: analytics({ closedTrades: 5, breakeven: 5 }),
        isLoading: false,
      }),
    );
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Winning Trades 0 Breakeven Trades 5 Losing Trades 0');
    expect(html).toContain('width:0%');
    expect(html).not.toContain('width:100%');
  });

  it('preserves negative signs in monetary metrics', () => {
    for (const component of [AnalyticsMetrics, PerformanceCharts]) {
      const html = renderToStaticMarkup(
        createElement(component, {
          analytics: analytics({
            closedTrades: 1,
            losses: 1,
            totalRealizedPnL: -10,
            expectancy: -10,
          }),
          isLoading: false,
        }),
      );
      expect(html).toContain('-$10');
    }
  });

  it('displays cash separately from equity and includes open entry fees', () => {
    const html = renderToStaticMarkup(
      createElement(PaperAccountHeader, {
        account: {
          startingBalance: 10_000,
          currentBalance: 9993,
          equity: 9968,
          openEntryCosts: 7,
          valuationStale: false,
          realizedPnL: 0,
          unrealizedPnL: -25,
          totalPnL: -32,
          accountPnLPct: -0.32,
          timestamp: '2026-11-20T12:00:00.000Z',
        },
        isLoading: false,
      }),
    );
    expect(html).toContain('Cash Balance');
    expect(html).toContain('$9,993');
    expect(html).toContain('Equity: $9,968');
    expect(html).toContain('-$32');
    expect(html).toContain('Includes $7 in entry fees');
  });

  it('warns when legacy trades are included', () => {
    const html = renderToStaticMarkup(
      createElement(AnalyticsMetrics, {
        analytics: analytics({ legacyTrades: 2 }),
        isLoading: false,
      }),
    );
    expect(html).toContain('2 legacy trades retain prior accounting');
  });

  it.each([
    ['no trades', {}],
    ['all wins', { closedTrades: 5, wins: 5, winRate: 100, profitFactor: null }],
    ['all losses', { closedTrades: 5, losses: 5, winRate: 0, profitFactor: 0 }],
    ['breakeven only', { closedTrades: 5, breakeven: 5, winRate: 0, profitFactor: null }],
  ] as const)('renders %s without throwing or displaying non-finite values', (_name, overrides) => {
    for (const component of [AnalyticsMetrics, PerformanceCharts]) {
      const html = renderToStaticMarkup(
        createElement(component, {
          analytics: analytics(overrides),
          isLoading: false,
        }),
      );
      expect(html).not.toMatch(/NaN|Infinity|undefined/);
    }
  });

  it('shows an undefined profit factor as a dash, not zero', () => {
    const html = renderToStaticMarkup(
      createElement(AnalyticsMetrics, {
        analytics: analytics(),
        isLoading: false,
      }),
    );
    expect(html).toContain('—');
  });
});
