import { createEnv } from '@atc/config';
import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { buildServer } from '../server.js';
import type { DatabaseLike } from '../db/mongo.js';

const NOW = new Date();

const baseEnv = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://localhost:27017',
  SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
  AUTH_MODE: 'disabled',
  LIVE_TRADING_ENABLED: 'false',
  ENABLE_SCHEDULER: 'false',
  AI_PROVIDER: 'disabled',
};

function stubDb(): DatabaseLike {
  return { db: null as Db | null, ping: async () => true };
}

function candles() {
  return Array.from({ length: 80 }, (_, index) => {
    const close = 1.08 + index * 0.0001;
    return {
      time: NOW.getTime() - (80 - index) * 3_600_000,
      open: close - 0.0002,
      high: close + 0.0004,
      low: close - 0.0004,
      close,
      volume: null,
    };
  });
}

function marketData() {
  return {
    getProviderHealth: () => [],
    getQuote: async () => ({
      instrument: 'EUR/USD',
      bid: 1.0878,
      ask: 1.088,
      mid: 1.0879,
      spread: 0.0002,
      provider: { id: 'fixture', displayName: 'Fixture', quality: 'reference' },
      observedAt: NOW.toISOString(),
      fetchedAt: NOW.toISOString(),
      ageSeconds: 1,
      stale: false,
      quality: 'reference',
      proxy: false,
    }),
    getCandles: async () => ({
      series: {
        instrument: 'EUR/USD', timeframe: '1h', candles: candles(),
        provider: { id: 'fixture-candles', displayName: 'Fixture candles', quality: 'reference' },
        quality: 'reference', proxy: false, fetchedAt: NOW.toISOString(),
        from: new Date(candles()[0]!.time).toISOString(), to: new Date(candles().at(-1)!.time).toISOString(),
        gaps: [], duplicatesRemoved: 0, notes: [],
      },
      cached: false,
    }),
  };
}

describe('normal API startup', () => {
  it('registers copilot analysis without an injected Copilot service', async () => {
    const app = await buildServer({
      env: createEnv(baseEnv),
      db: stubDb(),
      marketData: marketData() as never,
      news: { getProviderHealth: () => [], getNews: async () => ({ items: [] }) } as never,
      calendar: { getProviderHealth: () => [], getCalendar: async () => ({ events: [] }) } as never,
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/copilot/analyze',
        payload: { instrument: 'EUR/USD', timeframe: '1h', lookback: 80 },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('ok');
      expect(body.data.fallback).toBe(true);
      expect(body.data.report).toContain('Facts Only');
      expect(body.data.evidence.quote.provider).toBe('fixture');

      const history = await app.inject({
        method: 'POST',
        url: '/api/v1/copilot/history',
        payload: { instrument: 'EUR/USD', timeframe: '1h' },
      });
      expect(history.statusCode).toBe(200);
      expect(history.json().data.reports).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('reports facts-only copilot health through the provider endpoint', async () => {
    const app = await buildServer({
      env: createEnv(baseEnv),
      db: stubDb(),
      marketData: marketData() as never,
      news: { getProviderHealth: () => [], getNews: async () => ({ items: [] }) } as never,
      calendar: { getProviderHealth: () => [], getCalendar: async () => ({ events: [] }) } as never,
    });

    try {
      const response = await app.inject({ method: 'GET', url: '/health/providers' });
      expect(response.statusCode).toBe(200);
      const copilot = response
        .json()
        .providers.find((provider: { providerId: string }) => provider.providerId === 'ai-copilot');
      expect(copilot.status).toBe('ok');
      expect(copilot.message).toContain('Facts-only');
    } finally {
      await app.close();
    }
  });
});
