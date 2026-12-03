import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarketDataReadiness } from './MarketDataReadiness';
import type { MarketDataReadiness as Readiness } from '../lib/hooks';

const readiness: Readiness = {
  quote: {
    providerId: 'oanda', selected: true, configured: true, hasSuccessfulData: true,
    status: 'error', lastSuccessAt: '2026-11-20T12:00:00.000Z',
    lastError: 'secret-should-not-render',
  },
  candle: {
    providerId: 'twelvedata', selected: true, configured: false, hasSuccessfulData: false,
    status: 'not_configured', lastSuccessAt: null,
  },
};

function render(props: { readiness?: Readiness; isLoading?: boolean; hasError?: boolean }) {
  return renderToStaticMarkup(createElement(MarketDataReadiness, {
    isLoading: false, hasError: false, ...props,
  }));
}

describe('market data readiness', () => {
  it('distinguishes selected quote and candle providers, configuration, observations and current errors', () => {
    const html = render({ readiness });
    expect(html).toContain('Quote provider');
    expect(html).toContain('Candle provider');
    expect(html).toContain('oanda');
    expect(html).toContain('twelvedata');
    expect(html).toContain('Not configured');
    expect(html).toContain('Successful data observed');
    expect(html).toContain('No successful data observed');
    expect(html).toContain('2026-11-20T12:00:00.000Z');
    expect(html).toContain('Error');
    expect(html).toMatch(/not.*verified.*live/i);
    expect(html).not.toContain('secret-should-not-render');
  });

  it('shows loading, unavailable and legacy states without claiming provider readiness', () => {
    expect(render({ isLoading: true })).toContain('Loading market data readiness');
    expect(render({ hasError: true })).toContain('Market data readiness unavailable');
    expect(render({})).toContain('Market data readiness not reported');
  });

  it('warns when previously reported observations may be out of date after a refresh failure', () => {
    const html = render({ readiness, hasError: true });
    expect(html).toMatch(/last reported.*out of date/i);
    expect(html).toContain('oanda');
  });

  it('does not imply configured providers have already returned data', () => {
    const html = render({ readiness: { quote: {
      ...readiness.quote!, status: 'degraded', hasSuccessfulData: false, lastSuccessAt: null,
    } } });
    expect(html).toContain('Configured');
    expect(html).toContain('No successful data observed');
    expect(html).toContain('Degraded or not yet observed');
    expect(html).toContain('Readiness not reported.');
    expect(html).not.toContain('Last successful retrieval');
  });
});
