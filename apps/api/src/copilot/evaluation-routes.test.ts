import Fastify from 'fastify';
import type { MarketDataService } from '@atc/market-data';
import type { CandleSeries } from '@atc/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors.js';
import { registerCopilotEvaluationRoutes } from './evaluation-routes.js';
import type { CopilotAnalysisDocument, CopilotScenarioStore } from './store.js';

const record = {
  id: 'stored-analysis',
  instrument: 'EUR/USD',
  timeframe: '1h',
  createdAt: new Date('2026-02-01T01:02:00.000Z'),
  report: {
    generated_at: '2026-02-01T01:01:00.000Z',
    evidence: { evidence_strength: { direction: 'bullish' } },
  },
} as unknown as CopilotAnalysisDocument;

const series = {
  instrument: 'EUR/USD',
  timeframe: '1h',
  provider: { id: 'mock-candles', displayName: 'Mock candles', quality: 'live' },
  candles: [],
  fetchedAt: '2026-02-01T02:00:01.000Z',
  from: '2026-02-01T00:00:00.000Z',
  to: '2026-02-01T00:00:00.000Z',
  quality: 'live',
  proxy: false,
  duplicatesRemoved: 0,
  gaps: [],
  notes: [],
} satisfies CandleSeries;

const body = {
  instrument: 'EUR/USD',
  timeframe: '1h',
  spreadPips: 1,
  slippagePips: 0.5,
  commissionPerLot: 3,
};

const servers: Array<{ close: () => Promise<void> }> = [];

async function makeApp(records: CopilotAnalysisDocument[]) {
  const store: CopilotScenarioStore = {
    listForEvaluation: vi.fn().mockResolvedValue(records),
  };
  const marketData = {
    getCandles: vi.fn().mockResolvedValue({ series, cached: false }),
  } as unknown as MarketDataService;
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, _request, reply) => {
    const statusCode = error instanceof AppError ? error.statusCode : 500;
    return reply.code(statusCode).send({
      error: error instanceof Error ? error.message : 'Unexpected error',
    });
  });
  await registerCopilotEvaluationRoutes(app, {
    store,
    marketData,
    now: () => new Date('2026-02-01T02:00:02.000Z'),
  });
  servers.push(app);
  return { app, store, marketData };
}

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
});

describe('Copilot historical evaluation route', () => {
  it('loads records from the analysis store and candles from the market service', async () => {
    const { app, store, marketData } = await makeApp([record]);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/copilot/evaluation',
      payload: body,
    });

    expect(response.statusCode).toBe(200);
    expect(store.listForEvaluation).toHaveBeenCalledWith({
      instrument: 'EUR/USD',
      timeframe: '1h',
      limit: 500,
    });
    expect(marketData.getCandles).toHaveBeenCalledWith('EUR/USD', '1h', 5_000);
    expect(response.json().data.summary.storedRecords).toBe(1);
    expect(response.json().data.summary.forecastCalibration).toBe('not-measured');
    expect(response.json().data.summary.failures.stale_market_data).toBeUndefined();
  });

  it('does not request provider candles when there are no stored analyses', async () => {
    const { app, marketData } = await makeApp([]);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/copilot/evaluation',
      payload: body,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.summary.status).toBe('no-scenarios');
    expect(marketData.getCandles).not.toHaveBeenCalled();
  });

  it('rejects client-supplied candle prices and bounds cost assumptions', async () => {
    const { app, marketData } = await makeApp([record]);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/copilot/evaluation',
      payload: { ...body, candles: [{ time: 1, open: 1, high: 1, low: 1, close: 1 }] },
    });

    expect(response.statusCode).toBe(400);
    expect(marketData.getCandles).not.toHaveBeenCalled();
  });

  it('returns an empty result without exposing stored reports when none match', async () => {
    const { app } = await makeApp([]);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/copilot/evaluation',
      payload: body,
    });

    expect(response.json().data.signals).toEqual([]);
    expect(response.json().data).not.toHaveProperty('reports');
  });
});
