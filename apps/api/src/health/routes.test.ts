import { createEnv } from '@atc/config';
import { MarketDataService, createQuote } from '@atc/market-data';
import type { CalendarService } from '@atc/economic-calendar';
import type { NewsService } from '@atc/news';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseLike } from '../db/mongo.js';
import { registerHealthRoutes } from './routes.js';

describe('provider readiness endpoint', () => {
  it('fails instead of silently omitting readiness when the market-data dependency is incomplete', async () => {
    const env = createEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://localhost:27017',
      SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
      AUTH_MODE: 'disabled',
      LIVE_TRADING_ENABLED: 'false',
      ENABLE_SCHEDULER: 'false',
    });
    const app = Fastify({ logger: false });
    await registerHealthRoutes(app, {
      env,
      db: { db: null, ping: async () => true } as DatabaseLike,
      marketData: { getProviderHealth: () => [] } as unknown as MarketDataService,
      news: { getProviderHealth: () => [] } as unknown as NewsService,
      calendar: { getProviderHealth: () => [] } as unknown as CalendarService,
    });
    try {
      const response = await app.inject('/health/providers');
      expect(response.statusCode).toBe(500);
    } finally {
      await app.close();
    }
  });

  it('reports selected quote and candle observations without probing providers or changing readiness', async () => {
    const env = createEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://localhost:27017',
      SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
      AUTH_MODE: 'disabled',
      LIVE_TRADING_ENABLED: 'false',
      ENABLE_SCHEDULER: 'false',
    });
    const fetchQuote = vi.fn(async () => createQuote({
      instrument: 'EUR/USD', bid: 100, ask: 101,
      provider: { id: 'test', displayName: 'Test', quality: 'reference' },
      observedAt: new Date(), fetchedAt: new Date(),
    }));
    const marketData = new MarketDataService({
      env,
      quoteProvider: { id: 'test', displayName: 'Test', quality: 'reference', configured: true, fetchQuote },
      candleProvider: {
        id: 'test', displayName: 'Test', quality: 'reference', configured: false,
        fetchCandles: vi.fn(),
      },
    });
    const app = Fastify({ logger: false });
    await registerHealthRoutes(app, {
      env, marketData,
      db: { db: null, ping: async () => true } as DatabaseLike,
      news: { getProviderHealth: () => [] } as unknown as NewsService,
      calendar: { getProviderHealth: () => [] } as unknown as CalendarService,
    });
    try {
      const before = await app.inject('/health/providers');
      expect(before.statusCode).toBe(200);
      expect(before.json().marketDataReadiness).toMatchObject({
        quote: { providerId: 'test', selected: true, configured: true, hasSuccessfulData: false },
        candle: { providerId: 'test', selected: true, configured: false, hasSuccessfulData: false },
      });
      expect(fetchQuote).not.toHaveBeenCalled();
      await marketData.getQuote('EUR/USD');
      const after = await app.inject('/health/providers');
      expect(after.json().marketDataReadiness).toMatchObject({
        quote: { hasSuccessfulData: true },
        candle: { hasSuccessfulData: false },
      });
      marketData.invalidateCaches();
      fetchQuote.mockRejectedValueOnce(new Error('unlabelled-provider-secret'));
      await marketData.getQuotes(['EUR/USD']);
      const failed = await app.inject('/health/providers');
      expect(failed.json().marketDataReadiness.quote).toMatchObject({
        status: 'error', hasSuccessfulData: true, lastError: 'Provider request failed',
      });
      expect(failed.body).not.toContain('unlabelled-provider-secret');
      expect((await app.inject('/health/ready')).statusCode).toBe(200);
      expect(fetchQuote).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });
});
