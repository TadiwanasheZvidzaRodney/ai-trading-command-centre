import { createEnv } from '@atc/config';
import { MarketDataService, ProviderRequestError, createQuote } from '@atc/market-data';
import { describe, expect, it } from 'vitest';
import { buildServer } from '../server.js';

const canary = 'SYNTHETIC-CREDENTIAL-CANARY';

describe('market provider failure responses', () => {
  it('keeps existing status codes for partial quotes, total failures, candles and snapshots without leaking credentials', async () => {
    const env = createEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://localhost:27017',
      SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
      AUTH_MODE: 'disabled',
      LIVE_TRADING_ENABLED: 'false',
      ENABLE_SCHEDULER: 'false',
    });
    const failure = () => new ProviderRequestError(
      'test', 'PROVIDER_HTTP_ERROR', `https://example.invalid/?key=${canary} Bearer ${canary}`,
      { status: 401, body: canary },
    );
    const marketData = new MarketDataService({
      env,
      quoteProvider: {
        id: 'test', displayName: 'Test', quality: 'reference', configured: true,
        fetchQuote: async (instrument, context) => {
          if (instrument === 'EUR/USD') throw failure();
          return createQuote({
            instrument, bid: 100, ask: 101,
            provider: { id: 'test', displayName: 'Test', quality: 'reference' },
            observedAt: context.now(), fetchedAt: context.now(),
          });
        },
      },
      candleProvider: {
        id: 'test', displayName: 'Test', quality: 'reference', configured: true,
        fetchCandles: async () => { throw failure(); },
      },
    });
    const app = await buildServer({
      env, marketData, db: { db: null, ping: async () => true }, logger: false,
    });
    try {
      const partial = await app.inject('/api/v1/market/quotes?symbols=EUR/USD,GBP/USD');
      expect(partial.statusCode).toBe(200);
      expect(partial.json().errors[0]).toMatchObject({
        code: 'PROVIDER_HTTP_ERROR', message: 'Provider returned HTTP 401',
      });

      const all = await app.inject('/api/v1/market/quotes?symbols=EUR/USD');
      expect(all.statusCode).toBe(503);
      expect(all.json().error).toMatchObject({
        code: 'MARKET_DATA_UNAVAILABLE',
        details: { errors: [{ code: 'PROVIDER_HTTP_ERROR', message: 'Provider returned HTTP 401' }] },
      });

      const single = await app.inject('/api/v1/market/quotes/EUR/USD');
      expect(single.statusCode).toBe(503);
      expect(single.json().error).toMatchObject({
        code: 'MARKET_DATA_UNAVAILABLE', message: 'Provider returned HTTP 401',
        details: { originalCode: 'PROVIDER_HTTP_ERROR' },
      });

      const candles = await app.inject('/api/v1/market/candles/EUR/USD?timeframe=1d&limit=100');
      expect(candles.statusCode).toBe(503);
      expect(candles.json().error).toMatchObject({
        code: 'MARKET_DATA_UNAVAILABLE', message: 'Provider returned HTTP 401',
        details: { originalCode: 'PROVIDER_HTTP_ERROR' },
      });

      const snapshot = await app.inject('/api/v1/analysis/snapshot/EUR/USD/1d');
      expect(snapshot.statusCode).toBe(503);
      expect(snapshot.json().error).toMatchObject({
        code: 'CANDLE_SNAPSHOT_UNAVAILABLE', message: 'Provider returned HTTP 401',
      });
      for (const response of [partial, all, single, candles, snapshot]) {
        expect(response.body).not.toContain(canary);
      }
    } finally {
      await app.close();
    }
  });
});
