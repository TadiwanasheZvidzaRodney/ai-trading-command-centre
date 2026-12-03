import { describe, expect, it, vi } from 'vitest';
import { createCandleSeries, createQuote } from './normalize.js';
import { MarketDataService } from './service.js';
import { ProviderRequestError } from './errors.js';
import oandaPricing from './fixtures/oanda-pricing-xauusd.json';
import twelveDataCandles from './fixtures/twelvedata-candles-xauusd.json';
import type { CandleProvider, MarketDataEnv, ProviderContext, QuoteProvider } from './types.js';
import type { InstrumentSymbol, Timeframe } from '@atc/shared';

const now = new Date('2026-10-27T12:00:00.000Z');
const env: MarketDataEnv = {
  MARKET_DATA_QUOTE_PROVIDER: 'oanda',
  MARKET_DATA_CANDLE_PROVIDER: 'oanda',
  MARKET_DATA_OANDA_ENVIRONMENT: 'practice',
  MARKET_DATA_CACHE_QUOTE_SECONDS: 60,
  MARKET_DATA_CACHE_CANDLE_SECONDS: 60,
};

function setup(configured = true) {
  let current = now;
  const fetchQuote = vi.fn(async (instrument: InstrumentSymbol, context: ProviderContext) =>
    createQuote({
      instrument, bid: 100, ask: 101,
      provider: { id: 'same', displayName: 'Test', quality: 'reference' },
      observedAt: context.now(), fetchedAt: context.now(),
    }),
  );
  const fetchCandles = vi.fn(async (
    instrument: InstrumentSymbol, timeframe: Timeframe, _limit: number, context: ProviderContext,
  ) => createCandleSeries({
    instrument, timeframe,
    provider: { id: 'same', displayName: 'Test', quality: 'reference' },
    raw: [{ time: now.getTime(), open: 100, high: 102, low: 99, close: 101, volume: null }],
    fetchedAt: context.now(), proxy: false,
  }));
  const provider = { id: 'same', displayName: 'Test', quality: 'reference' as const, configured };
  const quoteProvider: QuoteProvider = { ...provider, fetchQuote };
  const candleProvider: CandleProvider = { ...provider, fetchCandles };
  const service = new MarketDataService({ env, quoteProvider, candleProvider, now: () => current });
  return {
    service, fetchQuote, fetchCandles,
    advance: (ms: number) => { current = new Date(current.getTime() + ms); },
  };
}

describe('market-data readiness', () => {
  it('tracks independently selected OANDA and Twelve Data adapters using mocked responses', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/pricing')) return Response.json(oandaPricing);
      if (url.pathname === '/time_series') return Response.json(twelveDataCandles);
      throw new Error('Unexpected mocked request');
    });
    const service = new MarketDataService({
      env: {
        ...env, MARKET_DATA_CANDLE_PROVIDER: 'twelvedata',
        MARKET_DATA_OANDA_API_TOKEN: 'dummy-token',
        MARKET_DATA_OANDA_ACCOUNT_ID: 'dummy-account',
        MARKET_DATA_TWELVE_DATA_API_KEY: 'dummy-key',
      },
      now: () => now,
      fetch: fetchImpl as typeof fetch,
    });
    expect(service.getProviderReadiness()).toMatchObject({
      quote: { providerId: 'oanda', configured: true, hasSuccessfulData: false },
      candle: { providerId: 'twelvedata', configured: true, hasSuccessfulData: false },
    });
    await service.getQuote('XAU/USD');
    expect(service.getProviderReadiness().candle.hasSuccessfulData).toBe(false);
    await service.getCandles('XAU/USD', '1d', 100);
    expect(service.getProviderReadiness()).toMatchObject({
      quote: { status: 'ok', hasSuccessfulData: true },
      candle: { status: 'ok', hasSuccessfulData: true },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(service.getProviderReadiness())).not.toContain('dummy-');
  });

  it('distinguishes selected, configured and observed data per capability even with the same provider', async () => {
    const { service, fetchQuote, fetchCandles, advance } = setup();
    expect(service.getProviderReadiness()).toMatchObject({
      quote: { providerId: 'same', selected: true, configured: true, hasSuccessfulData: false },
      candle: { providerId: 'same', selected: true, configured: true, hasSuccessfulData: false },
    });
    await service.getQuote('EUR/USD');
    expect(service.getProviderReadiness()).toMatchObject({
      quote: { status: 'ok', hasSuccessfulData: true, lastSuccessAt: now.toISOString() },
      candle: { status: 'degraded', hasSuccessfulData: false },
    });
    advance(10_000);
    await service.getQuote('EUR/USD');
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    expect(service.getProviderReadiness().quote.lastSuccessAt).toBe(now.toISOString());
    await Promise.all([
      service.getCandles('EUR/USD', '1d', 10),
      service.getCandles('EUR/USD', '1d', 10),
    ]);
    expect(fetchCandles).toHaveBeenCalledTimes(1);
    expect(service.getProviderReadiness().candle.hasSuccessfulData).toBe(true);
  });

  it('reports unconfigured without fetching', async () => {
    const { service, fetchQuote, fetchCandles } = setup(false);
    await service.getQuotes(['EUR/USD']);
    await expect(service.getCandles('EUR/USD', '1d', 10)).rejects.toThrow();
    expect(fetchQuote).not.toHaveBeenCalled();
    expect(fetchCandles).not.toHaveBeenCalled();
    expect(service.getProviderReadiness()).toMatchObject({
      quote: { selected: true, configured: false, status: 'not_configured', hasSuccessfulData: false },
      candle: { selected: true, configured: false, status: 'not_configured', hasSuccessfulData: false },
    });
  });

  it('records partial success as observed but degraded and hides untrusted error text', async () => {
    const { service, fetchQuote } = setup();
    fetchQuote.mockImplementationOnce(async () => {
      throw new ProviderRequestError('same', 'PROVIDER_HTTP_ERROR', 'arbitrary-secret', { status: 401 });
    });
    await service.getQuotes(['EUR/USD', 'GBP/USD']);
    const health = service.getProviderReadiness().quote;
    expect(health).toMatchObject({
      status: 'degraded', hasSuccessfulData: true, lastSuccessAt: now.toISOString(),
      lastError: 'Provider returned HTTP 401',
    });
    expect(JSON.stringify(service.getProviderHealth())).not.toContain('arbitrary-secret');
    expect(JSON.stringify(health)).not.toContain('arbitrary-secret');
  });

  it('records a stale source quote as observed but not healthy', async () => {
    const { service, fetchQuote } = setup();
    const quote = await fetchQuote('EUR/USD', {
      now: () => now, fetch, retries: 0, timeoutMs: 1, userAgent: 'test',
    });
    fetchQuote.mockResolvedValueOnce({
      ...quote,
      observedAt: new Date(now.getTime() - 180_000).toISOString(),
    });
    await service.getQuote('EUR/USD');
    expect(service.getProviderReadiness().quote).toMatchObject({
      status: 'degraded', hasSuccessfulData: true,
      lastError: 'Provider returned stale quote data',
    });
  });

  it('does not count invalid and empty results as observations and preserves history after failures', async () => {
    const { service, fetchQuote, fetchCandles } = setup();
    fetchQuote.mockResolvedValueOnce({ instrument: 'EUR/USD' } as never);
    await service.getQuotes(['EUR/USD']);
    expect(service.getProviderReadiness().quote).toMatchObject({ status: 'error', hasSuccessfulData: false });
    const validCandles = await fetchCandles('EUR/USD', '1d', 10, {
      now: () => now, fetch, retries: 0, timeoutMs: 1, userAgent: 'test',
    });
    fetchCandles.mockResolvedValueOnce({ ...validCandles, candles: [] });
    expect((await service.getCandles('EUR/USD', '1d', 10)).series.candles).toEqual([]);
    expect(service.getProviderReadiness().candle).toMatchObject({ status: 'error', hasSuccessfulData: false });
    await service.getQuote('EUR/USD');
    service.invalidateCaches();
    fetchQuote.mockRejectedValueOnce(new Error('unlabelled-secret'));
    await service.getQuotes(['EUR/USD']);
    expect(service.getProviderReadiness().quote).toMatchObject({
      status: 'error', hasSuccessfulData: true, lastSuccessAt: now.toISOString(),
    });
    expect(JSON.stringify(service.getProviderReadiness())).not.toContain('unlabelled-secret');
  });

  it('does not count mismatched source data or confuse same-provider capabilities', async () => {
    const { service, fetchQuote, fetchCandles } = setup();
    const quote = await fetchQuote('EUR/USD', {
      now: () => now, fetch, retries: 0, timeoutMs: 1, userAgent: 'test',
    });
    fetchQuote.mockResolvedValueOnce({ ...quote, provider: { ...quote.provider, id: 'other' } });
    await service.getQuotes(['EUR/USD']);
    expect(service.getProviderReadiness().quote).toMatchObject({
      status: 'error', hasSuccessfulData: false, lastError: 'Provider returned invalid data',
    });
    await service.getQuote('EUR/USD');
    fetchCandles.mockRejectedValueOnce(new Error('sensitive'));
    await expect(service.getCandles('EUR/USD', '1d', 10)).rejects.toThrow();
    expect(service.getProviderReadiness()).toMatchObject({
      quote: { status: 'ok', hasSuccessfulData: true },
      candle: { status: 'error', hasSuccessfulData: false },
    });
  });
});
