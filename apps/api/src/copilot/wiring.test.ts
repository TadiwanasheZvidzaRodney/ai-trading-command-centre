import { createEnv } from '@atc/config';
import type { Db } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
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

const openAiEnv = createEnv({
  ...baseEnv,
  AI_PROVIDER: 'openai-compatible',
  AI_BASE_URL: 'http://copilot.test/v1',
  AI_API_KEY: 'test-api-key',
  AI_MODEL: 'gpt-4o-mini',
});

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
    getProviderReadiness: () => {
      const state = {
        category: 'market-data', status: 'degraded', selected: true, configured: true,
        hasSuccessfulData: false, quality: 'reference', lastSuccessAt: null,
        lastErrorAt: null, lastError: null, latencyMs: null,
        message: 'Configured; awaiting the first live sample.',
      };
      return {
        quote: { ...state, providerId: 'fixture', displayName: 'Fixture' },
        candle: { ...state, providerId: 'fixture-candles', displayName: 'Fixture candles' },
      };
    },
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
  it('wires decision-ready market evidence to the OpenAI-compatible provider without private request data', async () => {
    const fetchMock = vi.fn(async (...args: unknown[]): Promise<Response> => {
      const url = String(args[0]);
      if (url.endsWith('/models')) return Response.json({ data: [] });
      if (url.endsWith('/chat/completions')) {
        return Response.json({
          choices: [{ message: { content: 'Market evidence reviewed; no actionable setup.' } }],
        });
      }
      throw new Error(`Unexpected mocked fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const app = await buildServer({
        env: openAiEnv,
        db: stubDb(),
        marketData: marketData() as never,
        news: { getProviderHealth: () => [], getNews: async () => ({ items: [] }) } as never,
        calendar: { getProviderHealth: () => [], getCalendar: async () => ({ events: [] }) } as never,
      });

      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/copilot/analyze',
          payload: {
            instrument: 'EUR/USD',
            timeframe: '1h',
            lookback: 80,
            account: 'ACCOUNT_PRIVATE_SENTINEL',
            trade: 'TRADE_PRIVATE_SENTINEL',
            journal: 'JOURNAL_PRIVATE_SENTINEL',
            session: 'SESSION_PRIVATE_SENTINEL',
          },
        });

        expect(response.statusCode).toBe(200);
        expect(response.json().data.fallback).toBe(false);
        const completionCall = fetchMock.mock.calls.find(([input]) =>
          String(input).endsWith('/chat/completions'),
        );
        expect(completionCall).toBeDefined();
        const requestOptions = completionCall?.[1] as { body?: unknown } | undefined;
        const requestBody = JSON.parse(String(requestOptions?.body)) as {
          model: string;
          messages: Array<{ content: string }>;
        };
        expect(requestBody.model).toBe('gpt-4o-mini');
        const prompt = requestBody.messages[0]?.content ?? '';
        expect(prompt).toContain('"instrument": "EUR/USD"');
        expect(prompt).toContain('"mid": 1.0879');
        expect(prompt).toContain('"trend": "uptrend"');
        expect(prompt).not.toContain('ACCOUNT_PRIVATE_SENTINEL');
        expect(prompt).not.toContain('TRADE_PRIVATE_SENTINEL');
        expect(prompt).not.toContain('JOURNAL_PRIVATE_SENTINEL');
        expect(prompt).not.toContain('SESSION_PRIVATE_SENTINEL');
      } finally {
        await app.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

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
