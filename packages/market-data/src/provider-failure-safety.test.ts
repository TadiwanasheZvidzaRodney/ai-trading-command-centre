import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { MarketDataError, ProviderRequestError } from './errors.js';
import { fetchJson } from './http.js';
import { createCandleSeries, createQuote } from './normalize.js';
import { OandaProvider } from './providers/oanda.js';
import { TwelveDataProvider } from './providers/twelvedata.js';
import { YahooCandleProvider } from './providers/yahoo.js';
import { MarketDataService } from './service.js';
import { providerContext } from './test-helpers.js';
import type { MarketDataEnv, QuoteProvider, CandleProvider } from './types.js';

const canary = 'SYNTHETIC-CREDENTIAL-CANARY';
const unsafe = `https://provider.invalid/account/${canary}?apikey=${canary} Bearer ${canary}`;
const env: MarketDataEnv = {
  MARKET_DATA_QUOTE_PROVIDER: 'oanda',
  MARKET_DATA_CANDLE_PROVIDER: 'twelvedata',
  MARKET_DATA_OANDA_ENVIRONMENT: 'practice',
  MARKET_DATA_CACHE_QUOTE_SECONDS: 60,
  MARKET_DATA_CACHE_CANDLE_SECONDS: 60,
};

function setup(error: unknown) {
  const logger = { warn: vi.fn(), error: vi.fn() };
  const quoteProvider: QuoteProvider = {
    id: 'test-quote', displayName: 'Test quote', quality: 'reference', configured: true,
    fetchQuote: async (instrument, context) => {
      if (instrument === 'EUR/USD') throw error;
      return createQuote({
        instrument, bid: 100, ask: 101,
        provider: { id: 'test-quote', displayName: 'Test quote', quality: 'reference' },
        observedAt: context.now(), fetchedAt: context.now(),
      });
    },
  };
  const candleProvider: CandleProvider = {
    id: 'test-candle', displayName: 'Test candle', quality: 'reference', configured: true,
    fetchCandles: async () => { throw error; },
  };
  return {
    logger,
    service: new MarketDataService({ env, quoteProvider, candleProvider, logger }),
  };
}

describe('provider failure safety', () => {
  it('keeps actionable HTTP status but removes arbitrary provider text from partial and total quote failures', async () => {
    const error = new ProviderRequestError('test-quote', 'PROVIDER_HTTP_ERROR', unsafe, {
      status: 401, retryable: false, body: canary,
    });
    const { service, logger } = setup(error);
    const partial = await service.getQuotes(['EUR/USD', 'GBP/USD']);
    expect(partial.quotes).toHaveLength(1);
    expect(partial.errors).toEqual([{
      instrument: 'EUR/USD', code: 'PROVIDER_HTTP_ERROR', message: 'Provider returned HTTP 401',
    }]);
    const failed = await service.getQuotes(['EUR/USD']);
    expect(failed.errors[0]).toMatchObject({
      code: 'PROVIDER_HTTP_ERROR', message: 'Provider returned HTTP 401',
    });
    await expect(service.getQuote('EUR/USD')).rejects.toMatchObject({
      code: 'MARKET_DATA_UNAVAILABLE', message: 'Provider returned HTTP 401',
      details: { providerId: 'test-quote', instrument: 'EUR/USD', originalCode: 'PROVIDER_HTTP_ERROR' },
    });
    const logs = inspect(logger.warn.mock.calls, { depth: null, showHidden: true });
    expect(JSON.stringify({ partial, failed, health: service.getProviderReadiness() })).not.toContain(canary);
    expect(logs).not.toContain(canary);
  });

  it('does not expose candle errors through exceptions or their causes', async () => {
    const { service, logger } = setup(new Error(unsafe, { cause: new Error(canary) }));
    let caught: unknown;
    try {
      await service.getCandles('EUR/USD', '1d', 10);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: 'MARKET_DATA_UNAVAILABLE', message: 'Provider request failed',
      details: { providerId: 'test-candle', originalCode: 'PROVIDER_UNAVAILABLE' },
    });
    expect(inspect(caught, { depth: null, showHidden: true })).not.toContain(canary);
    expect(inspect(logger.warn.mock.calls, { depth: null, showHidden: true })).not.toContain(canary);
  });

  it('shares concurrent candle failures safely and permits a later retry', async () => {
    const fetchCandles = vi.fn(async () => { throw new Error(unsafe); });
    const service = new MarketDataService({
      env,
      quoteProvider: {
        id: 'test', displayName: 'Test', quality: 'reference', configured: true,
        fetchQuote: async () => { throw new Error('not called'); },
      },
      candleProvider: { id: 'test', displayName: 'Test', quality: 'reference', configured: true, fetchCandles },
    });
    const results = await Promise.allSettled([
      service.getCandles('EUR/USD', '1d', 10),
      service.getCandles('EUR/USD', '1d', 10),
    ]);
    expect(fetchCandles).toHaveBeenCalledTimes(1);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      expect(inspect(result, { depth: null, showHidden: true })).not.toContain(canary);
    }
    await expect(service.getCandles('EUR/USD', '1d', 10)).rejects.toMatchObject({
      code: 'MARKET_DATA_UNAVAILABLE', message: 'Provider request failed',
    });
    expect(fetchCandles).toHaveBeenCalledTimes(2);
  });

  it('does not log untrusted persistence failures when returning provider data', async () => {
    const { logger } = setup(new Error(unsafe));
    const quoteProvider: QuoteProvider = {
      id: 'test', displayName: 'Test', quality: 'reference', configured: true,
      fetchQuote: async (instrument, context) => createQuote({
        instrument, bid: 100, ask: 101,
        provider: { id: 'test', displayName: 'Test', quality: 'reference' },
        observedAt: context.now(), fetchedAt: context.now(),
      }),
    };
    const candleProvider: CandleProvider = {
      id: 'test', displayName: 'Test', quality: 'reference', configured: true,
      fetchCandles: async (instrument, timeframe, _limit, context) => createCandleSeries({
        instrument, timeframe,
        provider: { id: 'test', displayName: 'Test', quality: 'reference' },
        raw: [{ time: context.now().getTime(), open: 100, high: 102, low: 99, close: 101, volume: null }],
        fetchedAt: context.now(), proxy: false,
      }),
    };
    const service = new MarketDataService({
      env, quoteProvider, candleProvider, logger,
      store: {
        saveQuotes: async () => { throw new Error(unsafe); },
        saveCandleSeries: async () => { throw new Error(unsafe); },
      },
    });
    expect((await service.getQuotes(['EUR/USD'])).quotes).toHaveLength(1);
    expect((await service.getCandles('EUR/USD', '1d', 10)).series.candles).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(inspect(logger.warn.mock.calls, { depth: null, showHidden: true })).not.toContain(canary);
  });

  it.each([
    ['PROVIDER_TIMEOUT', 'Provider request timed out'],
    ['PROVIDER_INVALID_RESPONSE', 'Provider returned invalid data'],
    ['UNSUPPORTED_INSTRUMENT', 'Provider does not support the instrument'],
    ['UNSUPPORTED_TIMEFRAME', 'Provider does not support the timeframe'],
  ] as const)('maps %s without provider-supplied text', async (code, message) => {
    const { service } = setup(new MarketDataError(code, unsafe));
    const result = await service.getQuotes(['EUR/USD']);
    expect(result.errors[0]).toMatchObject({ code, message });
    expect(JSON.stringify(result)).not.toContain(canary);
  });

  it('does not trust arbitrary status or error codes supplied by a provider', async () => {
    const invalidStatus = new ProviderRequestError('test-quote', 'PROVIDER_HTTP_ERROR', unsafe, {
      status: canary as unknown as number,
    });
    const { service } = setup(invalidStatus);
    expect((await service.getQuotes(['EUR/USD'])).errors[0]).toMatchObject({
      code: 'PROVIDER_HTTP_ERROR', message: 'Provider returned an HTTP error',
    });
    const invalidCode = new MarketDataError(canary as never, unsafe);
    const other = setup(invalidCode);
    expect((await other.service.getQuotes(['EUR/USD'])).errors[0]).toMatchObject({
      code: 'PROVIDER_UNAVAILABLE', message: 'Provider request failed',
    });
  });

  it('does not retain response bodies or transport error causes in HTTP client errors', async () => {
    const responseFetch = vi.fn(async () => new Response(unsafe, { status: 401 }));
    const request = fetchJson('https://provider.invalid/', providerContext(responseFetch), 'test');
    let responseError: unknown;
    try { await request; } catch (error) { responseError = error; }
    expect(responseError).toMatchObject({
      code: 'PROVIDER_HTTP_ERROR', message: 'Provider returned HTTP 401',
      details: { status: 401, retryable: false },
    });
    expect(inspect(responseError, { depth: null, showHidden: true })).not.toContain(canary);

    const failingFetch = vi.fn(async () => { throw new Error(unsafe, { cause: new Error(canary) }); });
    let networkError: unknown;
    try {
      await fetchJson('https://provider.invalid/', providerContext(failingFetch), 'test');
    } catch (error) { networkError = error; }
    expect(networkError).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', message: 'Provider request failed' });
    expect(inspect(networkError, { depth: null, showHidden: true })).not.toContain(canary);

    const invalidJson = vi.fn(async () => new Response(`{"token":"${canary}"`, { status: 200 }));
    let jsonError: unknown;
    try {
      await fetchJson('https://provider.invalid/', providerContext(invalidJson), 'test');
    } catch (error) { jsonError = error; }
    expect(jsonError).toMatchObject({ code: 'PROVIDER_INVALID_RESPONSE' });
    expect(inspect(jsonError, { depth: null, showHidden: true })).not.toContain(canary);
  });

  it('does not expose application-level provider error bodies from adapters', async () => {
    const providers = [
      {
        provider: new OandaProvider({ apiToken: 'dummy', accountId: 'dummy', environment: 'practice' }),
        body: { errorMessage: unsafe, errorCode: canary },
      },
      {
        provider: new TwelveDataProvider({ apiKey: 'dummy' }),
        body: { status: 'error', code: 400, message: unsafe },
      },
    ];
    for (const { provider, body } of providers) {
      const fetchImpl = vi.fn(async () => Response.json(body));
      let caught: unknown;
      try {
        await provider.fetchQuote('EUR/USD', providerContext(fetchImpl));
      } catch (error) { caught = error; }
      expect(caught).toMatchObject({ code: 'PROVIDER_INVALID_RESPONSE' });
      expect(inspect(caught, { depth: null, showHidden: true })).not.toContain(canary);
    }
  });

  it('does not expose Yahoo error descriptions when the adapter is called directly', async () => {
    const fetchImpl = vi.fn(async () => Response.json({
      chart: { error: { code: canary, description: unsafe } },
    }));
    let caught: unknown;
    try {
      await new YahooCandleProvider().fetchCandles('EUR/USD', '1d', 10, providerContext(fetchImpl));
    } catch (error) { caught = error; }
    expect(caught).toMatchObject({ code: 'PROVIDER_INVALID_RESPONSE' });
    expect(inspect(caught, { depth: null, showHidden: true })).not.toContain(canary);
  });
});
