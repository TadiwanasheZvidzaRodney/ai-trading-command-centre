import type { MarketDataService } from '@atc/market-data';
import type { Candle, CandleSeries } from '@atc/shared';
import { createEnv } from '@atc/config';
import * as backtesting from '@atc/backtesting';
import { BSON, type Db } from 'mongodb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../server.js';

type Doc = Record<string, unknown>;
type FakeSession = { staged: Map<FakeCollection, Doc[]> };
const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);

const baseEnv = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://localhost:27017',
  SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
  AUTH_MODE: 'disabled',
  LIVE_TRADING_ENABLED: 'false',
  ENABLE_SCHEDULER: 'false',
};

class FakeCollection {
  readonly docs: Doc[] = [];

  private writeDocs(session?: FakeSession): Doc[] {
    if (!session) return this.docs;
    let staged = session.staged.get(this);
    if (!staged) {
      staged = structuredClone(this.docs);
      session.staged.set(this, staged);
    }
    return staged;
  }

  async findOne(filter: Doc = {}): Promise<Doc | null> {
    return (
      this.docs.find((doc) => Object.entries(filter).every(([key, value]) => doc[key] === value)) ??
      null
    );
  }

  find(filter: Doc = {}) {
    const results = this.docs.filter((doc) =>
      Object.entries(filter).every(([key, value]) => doc[key] === value),
    );
    let sortSpec: Record<string, 1 | -1> = {};
    let limitCount = Number.POSITIVE_INFINITY;
    const cursor = {
      sort(spec: Record<string, 1 | -1>) {
        sortSpec = spec;
        return cursor;
      },
      limit(count: number) {
        limitCount = count;
        return cursor;
      },
      async toArray(): Promise<Doc[]> {
        const ordered = [...results].sort((a, b) => {
          for (const [key, direction] of Object.entries(sortSpec)) {
            const left = String(a[key]);
            const right = String(b[key]);
            if (left === right) continue;
            return (left < right ? -1 : 1) * (direction === -1 ? -1 : 1);
          }
          return 0;
        });
        return ordered.slice(0, limitCount).map((doc) => ({ ...doc }));
      },
    };
    return cursor;
  }

  async insertOne(
    doc: Doc,
    options?: { session?: FakeSession },
  ): Promise<{ acknowledged: true; insertedId: string }> {
    this.writeDocs(options?.session).push({ ...doc });
    return { acknowledged: true, insertedId: String(doc.runId ?? doc.id ?? 'id') };
  }

  async updateOne(filter: Doc, update: Doc, options?: { upsert?: boolean; session?: FakeSession }) {
    const docs = this.writeDocs(options?.session);
    let doc = docs.find((item) => item._id === filter._id);
    if (!doc && options?.upsert) {
      doc = { _id: filter._id, ...(update.$setOnInsert as Doc) };
      docs.push(doc);
    }
    if (!doc) return { matchedCount: 0 };
    for (const [key, condition] of Object.entries(filter)) {
      if (key !== '_id' && (doc[key] as number) > (condition as { $lte: number }).$lte) {
        return { matchedCount: 0 };
      }
    }
    if (update.$inc) {
      for (const [key, amount] of Object.entries(update.$inc as Record<string, number>)) {
        doc[key] = (doc[key] as number) + amount;
      }
    }
    return { matchedCount: 1 };
  }
}

function fakeDatabase(): {
  db: Db;
  collection(name: string): FakeCollection;
  failCommitUnknown(outcome?: 'committed' | 'aborted'): void;
} {
  const collections = new Map<string, FakeCollection>();
  let queue = Promise.resolve();
  let commitUnknown: 'committed' | 'aborted' | undefined;
  const get = (name: string): FakeCollection => {
    let collection = collections.get(name);
    if (!collection) {
      collection = new FakeCollection();
      collections.set(name, collection);
    }
    return collection;
  };
  return {
    db: {
      collection: get,
      client: {
        startSession() {
          const session = {
            staged: new Map<FakeCollection, Doc[]>(),
            async withTransaction(operation: () => Promise<void>) {
              const previous = queue;
              let release!: () => void;
              queue = new Promise<void>((resolve) => {
                release = resolve;
              });
              await previous;
              try {
                await operation();
                if (commitUnknown !== 'aborted') {
                  for (const [collection, staged] of session.staged) {
                    collection.docs.splice(0, collection.docs.length, ...staged);
                  }
                }
                if (commitUnknown) {
                  commitUnknown = undefined;
                  const error = new Error('unknown transaction commit result');
                  Object.assign(error, {
                    hasErrorLabel: (label: string) => label === 'UnknownTransactionCommitResult',
                  });
                  throw error;
                }
              } finally {
                release();
              }
            },
            async endSession() {},
          };
          return session;
        },
      },
    } as unknown as Db,
    collection: get,
    failCommitUnknown(outcome = 'committed') {
      commitUnknown = outcome;
    },
  };
}

function candles(count = 140): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 2000 + index * 0.5 + Math.sin(index / 5) * 12;
    return {
      time: START + index * DAY,
      open: close - 1,
      high: close + 4,
      low: close - 4,
      close,
      volume: null,
    };
  });
}

function fakeMarketData(
  series: Candle[] = candles(),
  overrides: Partial<CandleSeries> = {},
): MarketDataService {
  const candleSeries: CandleSeries = {
    instrument: 'XAU/USD',
    timeframe: '1d',
    provider: {
      id: 'fake',
      displayName: 'Fake candles',
      quality: 'reference',
    },
    candles: series,
    fetchedAt: new Date().toISOString(),
    from: new Date(series[0]?.time ?? START).toISOString(),
    to: new Date(series[series.length - 1]?.time ?? START).toISOString(),
    quality: 'reference',
    proxy: false,
    duplicatesRemoved: 0,
    gaps: [],
    notes: [],
    ...overrides,
  };
  return {
    getCandles: vi.fn(async () => ({
      series: candleSeries,
      cached: false,
    })),
    getQuotes: vi.fn(async () => ({ quotes: [], errors: [], fetchedAt: new Date().toISOString() })),
  } as unknown as MarketDataService;
}

const servers: Array<{ close: () => Promise<void> }> = [];

async function makeServer(marketData = fakeMarketData()) {
  const database = fakeDatabase();
  const app = await buildServer({
    env: createEnv(baseEnv),
    db: { db: database.db, ping: async () => true },
    logger: false,
    marketData,
  });
  servers.push(app);
  return { app, database };
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
});

const request = {
  instrument: 'XAU/USD',
  timeframe: '1d',
  from: '2026-01-01T00:00:00.000Z',
  to: '2026-04-01T00:00:00.000Z',
  strategyId: 'ema-trend',
  initialEquity: 10_000,
  riskPerTradePct: 1,
  spreadPips: 2,
  commissionPerLot: 7,
  slippagePips: 0.2,
  maxHoldBars: 20,
};

describe('backtest API', () => {
  it('does not refetch or replay while strategy implementation is unverified', async () => {
    const marketData = fakeMarketData();
    const { app, database } = await makeServer(marketData);
    const original = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(original.statusCode).toBe(201);
    const run = original.json().data;
    expect(run.dataset.candles).toHaveLength(run.candleCount);
    vi.mocked(marketData.getCandles).mockRejectedValue(new Error('provider must not be called'));
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/backtests/${run.runId}/replay`,
    });
    expect(replay.statusCode).toBe(409);
    expect(replay.json().error.code).toBe('IMPLEMENTATION_UNVERIFIED');
    expect(database.collection('backtest_runs').docs).toHaveLength(1);
  });

  it('refuses reproducibility when implementation changes without a version bump', async () => {
    const { app, database } = await makeServer();
    const original = backtesting.getStrategy;
    const strategy = original('ema-trend')!;
    const lookup = vi.spyOn(backtesting, 'getStrategy').mockReturnValue(strategy);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = created.json().data;
    expect(run.reproducibility).toMatchObject({ verified: false });
    lookup.mockReturnValue({ ...strategy, evaluate: () => null });
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/backtests/${run.runId}/replay`,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('IMPLEMENTATION_UNVERIFIED');
    expect(database.collection('backtest_runs').docs).toHaveLength(1);
  });

  it('pins whether the candle source was served from cache', async () => {
    const { app } = await makeServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });

    expect(response.json().data.dataset.source).toMatchObject({
      instrument: 'XAU/USD',
      timeframe: '1d',
      cached: false,
      fetchedAt: expect.any(String),
      duplicatesRemoved: 0,
    });
  });

  it('does not load pinned candles and trade history when listing runs', async () => {
    const { app, database } = await makeServer();
    const runs = database.collection('backtest_runs');
    const find = vi.spyOn(runs, 'find');
    await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    expect(find).toHaveBeenCalledWith(
      {},
      {
        projection: { dataset: 0, trades: 0, equityCurve: 0 },
      },
    );
  });

  it('does not refetch when replaying a legacy run without a dataset', async () => {
    const marketData = fakeMarketData();
    const { app, database } = await makeServer(marketData);
    await database.collection('backtest_runs').insertOne({ runId: 'legacy' });
    const response = await app.inject({ method: 'POST', url: '/api/v1/backtests/legacy/replay' });
    expect(response.statusCode).toBe(409);
    expect(marketData.getCandles).not.toHaveBeenCalled();
  });

  it('pins values independently of subsequent provider mutations', async () => {
    const data = candles();
    const { app } = await makeServer(fakeMarketData(data));
    const original = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = original.json().data;
    data[0]!.close = 5000;
    const fetched = await app.inject({ method: 'GET', url: `/api/v1/backtests/${run.runId}` });
    expect(fetched.json().data.dataset.candles[0].close).toBe(run.dataset.candles[0].close);
  });

  it('verifies the dataset after BSON serialization with undefined optional fields', async () => {
    const data = candles().map((candle) => ({ ...candle, complete: undefined }));
    const { app, database } = await makeServer(fakeMarketData(data));
    const original = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = original.json().data;
    const docs = database.collection('backtest_runs').docs;
    docs[0] = BSON.deserialize(BSON.serialize(docs[0]!));
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/backtests/${run.runId}/replay`,
    });
    expect(replay.statusCode).toBe(409);
    expect(replay.json().error.code).toBe('IMPLEMENTATION_UNVERIFIED');
  });

  it('refuses a replay if the pinned data is corrupted', async () => {
    const { app, database } = await makeServer();
    const original = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = original.json().data;
    const doc = database.collection('backtest_runs').docs[0]!;
    (doc.dataset as typeof run.dataset).candles[0].close = 1;
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/backtests/${run.runId}/replay`,
    });
    expect(replay.statusCode).toBe(409);
    expect(database.collection('backtest_runs').docs).toHaveLength(1);
  });

  it('refuses more than 5000 selected candles without writing a run', async () => {
    const { app, database } = await makeServer(fakeMarketData(candles(5001)));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: { ...request, to: new Date(START + 5000 * DAY).toISOString() },
    });
    expect(response.statusCode).toBe(413);
    expect(database.collection('backtest_runs').docs).toHaveLength(0);
  });

  it('does not promote a provider series for a different instrument', async () => {
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const { app } = await makeServer(fakeMarketData(candles(), { instrument: 'EUR/USD' }));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().data.verdict).toBe('insufficient-evidence');
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/backtests/${response.json().data.runId}/replay`,
    });
    expect(replay.statusCode).toBe(409);
  });

  it('refuses writes when retained-run capacity is exhausted', async () => {
    const { app, database } = await makeServer();
    await database.collection('backtest_capacity').insertOne({
      _id: 'pinned-runs-v1',
      count: 1000,
      bytes: 0,
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(507);
    expect(database.collection('backtest_runs').docs).toHaveLength(0);
  });

  it('rolls back capacity when the run insert fails', async () => {
    const { app, database } = await makeServer();
    await database.collection('backtest_capacity').insertOne({
      _id: 'pinned-runs-v1',
      count: 999,
      bytes: 0,
    });
    vi.spyOn(database.collection('backtest_runs'), 'insertOne').mockRejectedValueOnce(
      new Error('insert failed'),
    );
    const first = await app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request });
    expect(first.statusCode).toBe(500);
    expect(database.collection('backtest_capacity').docs[0]?.count).toBe(999);
    const second = await app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request });
    expect(second.statusCode).toBe(201);
    expect(database.collection('backtest_capacity').docs[0]?.count).toBe(1000);
    expect(database.collection('backtest_runs').docs).toHaveLength(1);
  });

  it('reports an ambiguous commit with a resolvable run id without retrying the insert', async () => {
    const { app, database } = await makeServer();
    database.failCommitUnknown();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('BACKTEST_COMMIT_UNKNOWN');
    const runId = response.json().error.details.runId;
    const fetched = await app.inject({ method: 'GET', url: `/api/v1/backtests/${runId}` });
    expect(fetched.statusCode).toBe(200);
    expect(database.collection('backtest_runs').docs).toHaveLength(1);
    expect(database.collection('backtest_capacity').docs[0]?.count).toBe(1);
  });

  it('leaves capacity available if an ambiguous commit actually aborted', async () => {
    const { app, database } = await makeServer();
    database.failCommitUnknown('aborted');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(503);
    const runId = response.json().error.details.runId;
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/backtests/${runId}` })).statusCode,
    ).toBe(404);
    expect(database.collection('backtest_capacity').docs[0]?.count).toBe(0);
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request })).statusCode,
    ).toBe(201);
  });

  it('fails closed without Mongo sessions', async () => {
    const { app, database } = await makeServer();
    Reflect.deleteProperty(database.db, 'client');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('TRANSACTIONS_REQUIRED');
    expect(database.collection('backtest_runs').docs).toHaveLength(0);
    expect(database.collection('backtest_capacity').docs).toHaveLength(0);
  });

  it('rejects an oversized Mongo document before reserving capacity', async () => {
    const { app, database } = await makeServer(
      fakeMarketData(candles(), { notes: ['x'.repeat(5 * 1024 * 1024)] }),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(413);
    expect(database.collection('backtest_capacity').docs).toHaveLength(0);
    expect(database.collection('backtest_runs').docs).toHaveLength(0);
  });

  it('refuses replay when the recorded strategy version is unavailable', async () => {
    const { app, database } = await makeServer();
    const original = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = original.json().data;
    (
      database.collection('backtest_runs').docs[0]!.strategy as { implementationVersion: string }
    ).implementationVersion = 'retired';
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/backtests/${run.runId}/replay`,
    });
    expect(response.statusCode).toBe(409);
    expect(database.collection('backtest_runs').docs).toHaveLength(1);
  });

  it('refuses replay when the stored configuration is malformed', async () => {
    const { app, database } = await makeServer();
    const original = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = original.json().data;
    (database.collection('backtest_runs').docs[0]!.config as { from: string }).from = 'invalid';
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/backtests/${run.runId}/replay`,
    });
    expect(response.statusCode).toBe(409);
    expect(database.collection('backtest_runs').docs).toHaveLength(1);
  });

  it('admits only one of two concurrent runs competing for the last retention slot', async () => {
    const { app, database } = await makeServer();
    await database.collection('backtest_capacity').insertOne({
      _id: 'pinned-runs-v1',
      count: 999,
      bytes: 0,
    });
    const responses = await Promise.all([
      app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request }),
      app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request }),
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 507]);
    expect(database.collection('backtest_runs').docs).toHaveLength(1);
  });

  it.each([
    ['duplicate', (data: Candle[]) => [...data, { ...data[10]!, complete: false }]],
    [
      'invalid geometry',
      (data: Candle[]) => data.map((c, i) => (i === 10 ? { ...c, high: c.low - 1 } : c)),
    ],
  ])('does not promote data with %s in the selected range', async (_label, change) => {
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const { app } = await makeServer(fakeMarketData(change(candles())));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().data.verdict).toBe('insufficient-evidence');
  });

  it('lists the built-in strategies', async () => {
    const { app } = await makeServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/backtests/strategies',
    });

    expect(response.statusCode).toBe(200);
    const ids = response.json().data.strategies.map((strategy: { id: string }) => strategy.id);
    expect(ids).toEqual(['ema-trend', 'rsi-reversion', 'breakout-20']);
  });

  it('runs a backtest, persists it, and makes it retrievable', async () => {
    const { app, database } = await makeServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });

    expect(response.statusCode).toBe(201);
    const body = response.json().data;
    expect(body.runId).toMatch(/^run_/);
    expect(body.inputHash).toMatch(/^[a-f0-9]{64}$/);
    expect(body.engineVersion).toBe(3);
    expect(body.strategy.id).toBe('ema-trend');
    expect(body.candleCount).toBe(91);
    expect(body.split.development.from).toBe('2026-01-01T00:00:00.000Z');
    expect(body.verdict).toBe('insufficient-evidence');
    expect(body.dataProvenance).toEqual({
      provider: { id: 'fake', displayName: 'Fake candles', quality: 'reference' },
      requestedRange: { from: request.from, to: request.to },
      sourceRange: {
        from: '2026-01-01T00:00:00.000Z',
        to: new Date(START + 139 * DAY).toISOString(),
      },
      selectedRange: { from: request.from, to: request.to },
      assessedAt: expect.any(String),
      quality: 'reference',
      proxy: false,
      gaps: [],
      completeness: {
        totalCandles: 91,
        completeCandles: 0,
        incompleteCandles: 0,
        unspecifiedCandles: 91,
        inProgressCandles: 0,
      },
    });
    expect(database.collection('backtest_runs').docs).toHaveLength(1);

    const fetched = await app.inject({
      method: 'GET',
      url: `/api/v1/backtests/${body.runId}`,
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json().data.inputHash).toBe(body.inputHash);

    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.runs).toHaveLength(1);
    expect(list.json().data.runs[0].runId).toBe(body.runId);
    expect(list.json().data.runs[0].dataProvenance).toEqual(body.dataProvenance);
    expect(database.collection('backtest_runs').docs[0]?.dataProvenance).toEqual(
      body.dataProvenance,
    );
  });

  it('warns when selected history is truncated even if the source spans the requested range', async () => {
    const data = candles();
    const selected = [data[5]!, data[10]!].map((candle) => ({ ...candle, complete: true }));
    const { app, database } = await makeServer(
      fakeMarketData([data[139]!, ...selected.reverse(), { ...data[0]!, time: START - DAY }], {
        from: new Date(START - DAY).toISOString(),
        to: new Date(data[139]!.time).toISOString(),
      }),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json().data;
    expect(body.candleCount).toBe(2);
    expect(body.dataProvenance.selectedRange).toEqual({
      from: new Date(START + 5 * DAY).toISOString(),
      to: new Date(START + 10 * DAY).toISOString(),
    });
    expect(body.dataProvenance.completeness).toEqual({
      totalCandles: 2,
      completeCandles: 2,
      incompleteCandles: 0,
      unspecifiedCandles: 0,
      inProgressCandles: 0,
    });
    expect(body.warnings).toContain('Candle history starts after the requested start date.');
    expect(body.warnings).toContain('Candle history ends before the requested end date.');
    expect(body.warnings.join(' ')).not.toContain('unspecified completeness');
    const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${body.runId}` });
    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    expect(detail.json().data.dataProvenance.selectedRange).toEqual(
      body.dataProvenance.selectedRange,
    );
    expect(list.json().data.runs[0].dataProvenance.selectedRange).toEqual(
      body.dataProvenance.selectedRange,
    );
    expect(database.collection('backtest_runs').docs[0]?.dataProvenance).toEqual(
      body.dataProvenance,
    );
  });

  it('warns when no candles fall in the requested range despite source candles on both sides', async () => {
    const data = candles();
    const { app } = await makeServer(
      fakeMarketData([{ ...data[0]!, time: START - DAY }, data[139]!]),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json().data;
    expect(body.candleCount).toBe(0);
    expect(body.dataProvenance.selectedRange).toEqual({ from: null, to: null });
    expect(body.dataProvenance.completeness.totalCandles).toBe(0);
    expect(body.warnings).toContain('No candle history falls within the requested range.');
    expect(body.warnings.join(' ')).not.toContain('unspecified completeness');
  });

  it('warns about unspecified completeness only for selected candles', async () => {
    const data = candles();
    const series: Candle[] = data.map((candle) => ({ ...candle, complete: true }));
    series[25] = data[25]!;
    series[120] = data[120]!;
    const { app } = await makeServer(fakeMarketData(series));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json().data;
    expect(body.dataProvenance.completeness).toEqual({
      totalCandles: 91,
      completeCandles: 90,
      incompleteCandles: 0,
      unspecifiedCandles: 1,
      inProgressCandles: 0,
    });
    expect(body.warnings).toContain(
      '1 candle(s) in the requested range have unspecified completeness; closed status is unknown.',
    );
    expect(body.warnings).not.toContain('Candle history starts after the requested start date.');
    expect(body.warnings).not.toContain('Candle history ends before the requested end date.');
  });

  it('records only candles the engine selects when timestamps are duplicated or OHLC is invalid', async () => {
    const data = candles();
    const first = { ...data[5]!, complete: true };
    const duplicate = { ...first, complete: false };
    const invalid = { ...data[10]!, close: Number.NaN, complete: false };
    const last = { ...data[15]!, complete: true };
    const { app } = await makeServer(fakeMarketData([last, invalid, first, duplicate]));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json().data;
    expect(body.candleCount).toBe(2);
    expect(body.dataProvenance.selectedRange).toEqual({
      from: new Date(first.time).toISOString(),
      to: new Date(last.time).toISOString(),
    });
    expect(body.dataProvenance.completeness).toEqual({
      totalCandles: 2,
      completeCandles: 2,
      incompleteCandles: 0,
      unspecifiedCandles: 0,
      inProgressCandles: 0,
    });
  });

  it('retains provenance and warnings for proxy, incomplete, and gapped candle data', async () => {
    const data = candles();
    data[50] = { ...data[50]!, complete: false };
    const gap = {
      after: data[40]!.time,
      before: data[42]!.time,
      missing: 1,
      expected: false,
    };
    const { app } = await makeServer(
      fakeMarketData(data, {
        provider: { id: 'proxy-feed', displayName: 'Proxy feed', quality: 'proxy' },
        quality: 'proxy',
        proxy: true,
        proxyFor: 'XAU/USD',
        gaps: [gap],
        notes: ['Source-specific proxy limitation.'],
      }),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });

    expect(response.statusCode).toBe(201);
    const body = response.json().data;
    expect(body.dataProvenance).toMatchObject({
      provider: { id: 'proxy-feed', quality: 'proxy' },
      quality: 'proxy',
      proxy: true,
      proxyFor: 'XAU/USD',
      gaps: [gap],
      completeness: {
        totalCandles: 91,
        completeCandles: 0,
        incompleteCandles: 1,
        unspecifiedCandles: 90,
        inProgressCandles: 0,
      },
    });
    expect(body.warnings.join(' ')).toContain('proxy candle data');
    expect(body.warnings.join(' ')).toContain('unexpected candle data gaps');
    expect(body.warnings.join(' ')).toContain('incomplete candle');
    expect(body.warnings).toContain('Source-specific proxy limitation.');
  });

  it.each([
    {
      label: 'missing start',
      makeCandles: (data: Candle[]) => data.slice(1),
      overrides: {},
      warning: 'starts after the requested start',
    },
    {
      label: 'missing end',
      makeCandles: (data: Candle[]) => data.slice(0, 90),
      overrides: {},
      warning: 'ends before the requested end',
    },
    {
      label: 'no candles in range',
      makeCandles: (data: Candle[]) => data.slice(100),
      overrides: {},
      warning: 'No candle history falls within the requested range',
    },
    {
      label: 'proxy flag',
      makeCandles: (data: Candle[]) => data,
      overrides: { proxy: true },
      warning: 'proxy candle data',
    },
    {
      label: 'proxy instrument',
      makeCandles: (data: Candle[]) => data,
      overrides: { proxyFor: 'XAU/USD' as const },
      warning: 'proxy candle data',
    },
    {
      label: 'proxy series quality',
      makeCandles: (data: Candle[]) => data,
      overrides: { quality: 'proxy' as const },
      warning: 'proxy candle data',
    },
    {
      label: 'proxy provider quality',
      makeCandles: (data: Candle[]) => data,
      overrides: { provider: { id: 'fake', displayName: 'Fake', quality: 'proxy' as const } },
      warning: 'proxy candle data',
    },
    {
      label: 'delayed series quality',
      makeCandles: (data: Candle[]) => data,
      overrides: { quality: 'delayed' as const },
      warning: 'delayed candle data',
    },
    {
      label: 'delayed provider quality',
      makeCandles: (data: Candle[]) => data,
      overrides: { provider: { id: 'fake', displayName: 'Fake', quality: 'delayed' as const } },
      warning: 'delayed candle data',
    },
    {
      label: 'provider delay',
      makeCandles: (data: Candle[]) => data,
      overrides: {
        provider: {
          id: 'fake',
          displayName: 'Fake',
          quality: 'reference' as const,
          delaySeconds: 1,
        },
      },
      warning: 'delayed candle data',
    },
    {
      label: 'unexpected gap',
      makeCandles: (data: Candle[]) => data,
      overrides: {
        gaps: [{ after: START + DAY, before: START + 3 * DAY, missing: 1, expected: false }],
      },
      warning: 'unexpected candle data gaps',
    },
    {
      label: 'incomplete candle',
      makeCandles: (data: Candle[]) =>
        data.map((candle, index) => (index === 10 ? { ...candle, complete: false } : candle)),
      overrides: {},
      warning: 'incomplete candle',
    },
  ])(
    'does not publish a profitable verdict with $label',
    async ({ makeCandles, overrides, warning }) => {
      const original = backtesting.runBacktest;
      const engine = vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
        ...original(input),
        verdict: 'out-of-sample-profitable',
      }));
      const data = makeCandles(candles().map((candle) => ({ ...candle, complete: true })));
      const { app, database } = await makeServer(fakeMarketData(data, overrides));
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/backtests',
        payload: request,
      });
      expect(response.statusCode).toBe(201);
      const body = response.json().data;
      const engineResult = engine.mock.results[0]!.value;
      expect(engineResult.verdict).toBe('out-of-sample-profitable');
      expect(body.verdict).toBe('insufficient-evidence');
      expect(body.warnings.join(' ')).toContain(warning);
      expect(body.warnings).toContain(
        'Verdict is insufficient-evidence because the candle data is unsuitable.',
      );
      expect(body.metrics).toEqual(engineResult.metrics);
      expect(body.splitMetrics).toEqual(engineResult.splitMetrics);
      expect(body.trades).toEqual(engineResult.trades);
      expect(database.collection('backtest_runs').docs[0]?.verdict).toBe('insufficient-evidence');
      const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${body.runId}` });
      const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
      expect(detail.json().data.verdict).toBe('insufficient-evidence');
      expect(list.json().data.runs[0].verdict).toBe('insufficient-evidence');
    },
  );

  it('does not downgrade profitability solely for unspecified completeness or irrelevant gaps', async () => {
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const { app } = await makeServer(
      fakeMarketData(candles(), {
        gaps: [
          { after: START + DAY, before: START + 3 * DAY, missing: 1, expected: true },
          { after: START + 100 * DAY, before: START + 102 * DAY, missing: 1, expected: false },
        ],
      }),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().data.verdict).toBe('out-of-sample-profitable');
    expect(response.json().data.warnings.join(' ')).toContain('unspecified completeness');
  });

  it('downgrades a profitable verdict when selected Yahoo-style candles have not closed', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-03-31T12:00:00.000Z'));
    const original = backtesting.runBacktest;
    const engine = vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const { app, database } = await makeServer(fakeMarketData(candles()));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json().data;
    expect(engine.mock.results[0]!.value.verdict).toBe('out-of-sample-profitable');
    expect(body.verdict).toBe('insufficient-evidence');
    expect(body.dataProvenance.completeness.inProgressCandles).toBe(2);
    expect(body.dataProvenance.assessedAt).toBe('2026-03-31T12:00:00.000Z');
    expect(body.warnings).toContain(
      'Backtest includes 2 candle(s) in the requested range that have not yet closed by the assessment time.',
    );
    expect(body.metrics).toEqual(engine.mock.results[0]!.value.metrics);
    expect(body.candleCount).toBe(91);
    const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${body.runId}` });
    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    expect(detail.json().data.dataProvenance.completeness.inProgressCandles).toBe(2);
    expect(list.json().data.runs[0].dataProvenance.completeness.inProgressCandles).toBe(2);
    expect(database.collection('backtest_runs').docs[0]?.verdict).toBe('insufficient-evidence');
  });

  it('does not penalize historical unspecified bars at the close boundary or future bars outside the range', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-04-02T00:00:00.000Z'));
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const { app } = await makeServer(fakeMarketData(candles()));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json().data;
    expect(body.verdict).toBe('out-of-sample-profitable');
    expect(body.dataProvenance.completeness.inProgressCandles).toBe(0);
    expect(body.warnings.join(' ')).toContain('unspecified completeness');
    expect(body.warnings.join(' ')).not.toContain('have not yet closed');
  });

  it('does not trust an explicitly complete flag on a candle whose timeframe has not elapsed', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-04-01T12:00:00.000Z'));
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const data = candles().map((candle) => ({ ...candle, complete: true }));
    const { app } = await makeServer(fakeMarketData(data));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().data.verdict).toBe('insufficient-evidence');
    expect(response.json().data.dataProvenance.completeness.inProgressCandles).toBe(1);
  });

  it('uses the requested timeframe and the exact close boundary for in-progress assessment', async () => {
    const hour = 3_600_000;
    const close = START + 91 * hour;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(close - 1);
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const hourly = candles().map((candle, index) => ({ ...candle, time: START + index * hour }));
    const { app } = await makeServer(fakeMarketData(hourly, { timeframe: '1h' }));
    const payload = { ...request, timeframe: '1h', to: new Date(START + 90 * hour).toISOString() };
    const before = await app.inject({ method: 'POST', url: '/api/v1/backtests', payload });
    expect(before.statusCode).toBe(201);
    expect(before.json().data.verdict).toBe('insufficient-evidence');
    expect(before.json().data.dataProvenance.completeness.inProgressCandles).toBe(1);

    clock.mockReturnValue(close);
    const atClose = await app.inject({ method: 'POST', url: '/api/v1/backtests', payload });
    expect(atClose.statusCode).toBe(201);
    expect(atClose.json().data.verdict).toBe('out-of-sample-profitable');
    expect(atClose.json().data.dataProvenance.completeness.inProgressCandles).toBe(0);
  });

  it('does not downgrade profitability for explicitly incomplete candles outside the requested range', async () => {
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const data = candles().map((candle, index) => ({ ...candle, complete: index !== 100 }));
    const { app } = await makeServer(fakeMarketData(data));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().data.verdict).toBe('out-of-sample-profitable');
    expect(response.json().data.dataProvenance.completeness.incompleteCandles).toBe(0);
  });

  it('also marks an unprofitable verdict insufficient when the data is unsuitable', async () => {
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-not-profitable',
    }));
    const { app } = await makeServer(fakeMarketData(candles(), { proxy: true }));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().data.verdict).toBe('insufficient-evidence');
  });

  it('preserves a stored historical profitable verdict without rewriting provenance', async () => {
    const { app, database } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = created.json().data;
    run.verdict = 'out-of-sample-profitable';
    run.dataProvenance.proxy = true;
    delete run.dataProvenance.selectedRange;
    delete run.dataProvenance.assessedAt;
    delete run.dataProvenance.completeness.inProgressCandles;
    database.collection('backtest_runs').docs[0] = run;
    const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${run.runId}` });
    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    expect(detail.json().data.verdict).toBe('out-of-sample-profitable');
    expect(list.json().data.runs[0].verdict).toBe('out-of-sample-profitable');
    expect(database.collection('backtest_runs').docs[0]).toEqual(run);
  });

  it.each(['missing', 'null'])(
    'qualifies legacy profitable results with %s provenance without rewriting them',
    async (provenance) => {
      const { app, database } = await makeServer();
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/backtests',
        payload: request,
      });
      const stored = database.collection('backtest_runs').docs[0]!;
      if (provenance === 'missing') delete stored.dataProvenance;
      else stored.dataProvenance = null;
      stored.verdict = 'out-of-sample-profitable';
      stored.warnings = ['Original warning'];
      const original = structuredClone(stored);
      const runId = created.json().data.runId;

      const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${runId}` });
      const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });

      expect(detail.statusCode).toBe(200);
      expect(list.statusCode).toBe(200);
      for (const result of [detail.json().data, list.json().data.runs[0]]) {
        expect(result.verdict).toBe('insufficient-evidence');
        expect(result.warnings).toContain(
          'Candle data provenance is missing; rerun this backtest before relying on its verdict.',
        );
        expect(result.warnings).toContain('Original warning');
        expect(result.metrics).toEqual(original.metrics);
      }
      expect(database.collection('backtest_runs').docs[0]).toEqual(original);
    },
  );

  it('labels version 2 results as legacy in both detail and list', async () => {
    const { app, database } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = created.json().data;
    const doc = database.collection('backtest_runs').docs[0]!;
    doc.engineVersion = 2;
    doc.verdict = 'out-of-sample-profitable';
    const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${run.runId}` });
    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    for (const result of [detail.json().data, list.json().data.runs[0]]) {
      expect(result.verdict).toBe('insufficient-evidence');
      expect(result.warnings.join(' ')).toContain('older backtest engine');
    }
    expect(doc.verdict).toBe('out-of-sample-profitable');
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/backtests/${run.runId}/replay`,
    });
    expect(replay.statusCode).toBe(409);
  });

  it('preserves both warnings when a legacy run has an older engine and no provenance', async () => {
    const { app, database } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = created.json().data;
    delete run.dataProvenance;
    delete run.engineVersion;
    run.verdict = 'out-of-sample-profitable';
    run.warnings = ['Original warning'];
    database.collection('backtest_runs').docs[0] = structuredClone(run);

    const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${run.runId}` });
    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    for (const result of [detail.json().data, list.json().data.runs[0]]) {
      expect(result.verdict).toBe('insufficient-evidence');
      expect(result.warnings.join(' ')).toContain('older backtest engine');
      expect(result.warnings.join(' ')).toContain('provenance is missing');
      expect(result.warnings).toContain('Original warning');
    }
    expect(database.collection('backtest_runs').docs[0]).toEqual(run);
  });

  it('keeps new safe profitable runs unchanged on detail and listing', async () => {
    const original = backtesting.runBacktest;
    vi.spyOn(backtesting, 'runBacktest').mockImplementation((input) => ({
      ...original(input),
      verdict: 'out-of-sample-profitable',
    }));
    const { app } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = created.json().data;
    expect(run.verdict).toBe('out-of-sample-profitable');
    const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${run.runId}` });
    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    expect(detail.json().data.verdict).toBe('out-of-sample-profitable');
    expect(detail.json().data.warnings).toEqual(run.warnings);
    expect(list.json().data.runs[0].verdict).toBe('out-of-sample-profitable');
    expect(list.json().data.runs[0]).not.toHaveProperty('warnings');
  });

  it('serves runs with older provenance without inventing a selected range', async () => {
    const { app, database } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    const run = created.json().data;
    delete run.dataProvenance.selectedRange;
    database.collection('backtest_runs').docs[0] = run;

    const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${run.runId}` });
    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    expect(detail.json().data.dataProvenance).toEqual(run.dataProvenance);
    expect(list.json().data.runs[0].dataProvenance).toEqual(run.dataProvenance);
    expect(database.collection('backtest_runs').docs[0]).toEqual(run);
  });

  it('produces the same input hash for the same stored configuration', async () => {
    const { app } = await makeServer();
    const first = await app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request });
    const second = await app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().data.inputHash).toBe(first.json().data.inputHash);
    expect(second.json().data.id).toBe(first.json().data.id);
    expect(second.json().data.runId).not.toBe(first.json().data.runId);
  });

  it('does not present older split verdicts as reliable without rewriting stored runs', async () => {
    const { app, database } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(created.statusCode).toBe(201);
    const { engineVersion: _engineVersion, ...original } = created.json().data;
    const run = {
      ...original,
      verdict: 'out-of-sample-profitable',
      warnings: [],
    };
    database.collection('backtest_runs').docs[0] = run;

    const detail = await app.inject({ method: 'GET', url: `/api/v1/backtests/${run.runId}` });
    const list = await app.inject({ method: 'GET', url: '/api/v1/backtests' });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.verdict).toBe('insufficient-evidence');
    expect(detail.json().data.warnings.join(' ')).toContain('rerun');
    expect(list.json().data.runs[0].verdict).toBe('insufficient-evidence');
    expect(database.collection('backtest_runs').docs[0]).toEqual(run);
  });

  it('rejects unknown strategies', async () => {
    const { app } = await makeServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: { ...request, strategyId: 'not-a-strategy' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('UNKNOWN_STRATEGY');
  });

  it('returns 503 when no candle history is available', async () => {
    const { app } = await makeServer(fakeMarketData([]));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/backtests',
      payload: request,
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('NO_CANDLE_DATA');
  });

  it('returns 404 for an unknown stored run', async () => {
    const { app } = await makeServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/backtests/run_missing',
    });
    expect(response.statusCode).toBe(404);
  });
});
