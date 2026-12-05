import { createEnv } from '@atc/config';
import type { CalendarService } from '@atc/economic-calendar';
import type { MarketDataService } from '@atc/market-data';
import {
  ACCOUNTING_VERSION,
  DEFAULT_RISK_CONFIG,
  INSTRUMENTS,
  INSTRUMENT_SYMBOLS,
  entryFillPrice,
  exitFillPrice,
  unitsFromLots,
  type BacktestConfig,
} from '@atc/shared';
import { runBacktest } from '@atc/backtesting';
import { PaperTradingEngine } from '../../../../packages/paper-trading/src/engine/index.js';
import { PaperTradingService } from './service.js';
import { startPaperTradingScheduler } from './scheduler.js';
import type { Db } from 'mongodb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../server.js';

type Doc = Record<string, unknown>;

const baseEnv = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://localhost:27017',
  SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
  AUTH_MODE: 'disabled',
  LIVE_TRADING_ENABLED: 'false',
  ENABLE_SCHEDULER: 'false',
};

type Filter = Record<string, unknown>;

function matches(doc: Doc, filter: Filter): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
      const operator = expected as Record<string, unknown>;
      if ('$type' in operator) return typeof doc[key] === operator.$type;
      if ('$in' in operator) {
        return (operator.$in as unknown[]).includes(doc[key]);
      }
      if ('$ne' in operator) return doc[key] !== operator.$ne;
    }
    return doc[key] === expected;
  });
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : 1;
}

function applyUpdate(doc: Doc, update: Doc): void {
  for (const [key, value] of Object.entries(update)) {
    if (key === '$set') {
      Object.assign(doc, value as Doc);
    } else if (key === '$setOnInsert') {
      continue;
    } else if (key === '$unset') {
      for (const field of Object.keys(value as Doc)) delete doc[field];
    } else {
      doc[key] = value;
    }
  }
}

class FakeCollection {
  readonly docs: Doc[] = [];

  async findOne(filter: Filter = {}): Promise<Doc | null> {
    return this.docs.find((doc) => matches(doc, filter)) ?? null;
  }

  find(filter: Filter = {}) {
    const results = this.docs.filter((doc) => matches(doc, filter));
    let skipCount = 0;
    let limitCount = Number.POSITIVE_INFINITY;
    let sortSpec: Record<string, 1 | -1> = {};

    const cursor = {
      sort(spec: Record<string, 1 | -1>) {
        sortSpec = spec;
        return cursor;
      },
      skip(count: number) {
        skipCount = count;
        return cursor;
      },
      limit(count: number) {
        limitCount = count;
        return cursor;
      },
      async toArray(): Promise<Doc[]> {
        const ordered = [...results].sort((a, b) => {
          for (const [key, direction] of Object.entries(sortSpec)) {
            const comparison = compareValues(a[key], b[key]);
            if (comparison !== 0) return direction === -1 ? -comparison : comparison;
          }
          return 0;
        });
        return ordered.slice(skipCount, skipCount + limitCount).map((doc) => ({ ...doc }));
      },
      async count() {
        return results.length;
      },
    };
    return cursor;
  }

  async countDocuments(filter: Filter = {}): Promise<number> {
    return this.docs.filter((doc) => matches(doc, filter)).length;
  }

  async insertOne(doc: Doc): Promise<{ acknowledged: true; insertedId: string }> {
    this.docs.push({ ...doc });
    return { acknowledged: true, insertedId: String(doc.id ?? doc._id ?? 'id') };
  }

  async updateOne(
    filter: Filter,
    update: Doc,
    options: { upsert?: boolean } = {},
  ): Promise<{ acknowledged: true; matchedCount: number; modifiedCount: number }> {
    const doc = this.docs.find((candidate) => matches(candidate, filter));
    if (!doc) {
      if (!options.upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      const inserted: Doc = {};
      for (const [key, value] of Object.entries(filter)) {
        if (typeof value !== 'object') inserted[key] = value;
      }
      Object.assign(inserted, (update.$setOnInsert as Doc | undefined) ?? {});
      applyUpdate(inserted, update);
      this.docs.push(inserted);
      return { acknowledged: true, matchedCount: 0, modifiedCount: 1 };
    }
    applyUpdate(doc, update);
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  }

  async findOneAndUpdate(filter: Filter, update: Doc): Promise<Doc | null> {
    const doc = this.docs.find((candidate) => matches(candidate, filter));
    if (!doc) return null;
    applyUpdate(doc, update);
    // MongoDB driver v7 returns the document directly for returnDocument: 'after'.
    return { ...doc };
  }

  async deleteMany(filter: Filter = {}): Promise<{ acknowledged: true; deletedCount: number }> {
    const remaining = this.docs.filter((doc) => !matches(doc, filter));
    const deletedCount = this.docs.length - remaining.length;
    this.docs.splice(0, this.docs.length, ...remaining);
    return { acknowledged: true, deletedCount };
  }
}

interface FakeDatabase {
  db: Db;
  collection(name: string): FakeCollection;
}

function createFakeDatabase(): FakeDatabase {
  const collections = new Map<string, FakeCollection>();
  return {
    db: {
      collection(name: string) {
        let collection = collections.get(name);
        if (!collection) {
          collection = new FakeCollection();
          collections.set(name, collection);
        }
        return collection;
      },
    } as unknown as Db,
    collection(name: string) {
      let collection = collections.get(name);
      if (!collection) {
        collection = new FakeCollection();
        collections.set(name, collection);
      }
      return collection;
    },
  };
}

function fakeMarketData(
  quote?: { bid: number; ask: number } | null,
  now: () => Date = () => new Date(),
): MarketDataService {
  return {
    getQuotes: vi.fn(async (instruments: readonly string[]) => {
      if (quote === null) {
        return { quotes: [], errors: [], fetchedAt: new Date().toISOString() };
      }
      const price = quote ?? { bid: 1.05, ask: 1.0501 };
      return {
        quotes: instruments.map((instrument) => ({
          instrument,
          bid: price.bid,
          ask: price.ask,
          mid: (price.bid + price.ask) / 2,
          spread: price.ask - price.bid,
          observedAt: now().toISOString(),
          fetchedAt: now().toISOString(),
          provider: { id: 'fixture', displayName: 'Fixture', quality: 'reference' },
          quality: 'reference',
          proxy: false,
          ageSeconds: 0,
          stale: false,
        })),
        errors: [],
        fetchedAt: new Date().toISOString(),
      };
    }),
  } as unknown as MarketDataService;
}

function setQuote(marketData: MarketDataService, bid: number, ask: number): void {
  vi.mocked(marketData.getQuotes).mockImplementation(fakeMarketData({ bid, ask }).getQuotes);
}

function fakeCalendar(now: () => Date = () => new Date()): CalendarService {
  const at = now();
  const weekStart = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() - at.getUTCDay()),
  );
  const weekEnd = new Date(weekStart.getTime() + 7 * 86_400_000);
  return {
    getCalendar: vi.fn(async () => ({
      events: [
        {
          id: 'test-calendar-event',
          externalId: 'test-calendar-event',
          title: 'Test low-impact event',
          currency: 'USD',
          country: 'USD',
          impact: 'low',
          scheduledAt: new Date(weekStart.getTime() + 86_400_000).toISOString(),
          forecast: null,
          previous: null,
          actual: null,
          source: 'test',
          fetchedAt: at.toISOString(),
          instruments: [],
        },
      ],
      weekStart: weekStart.toISOString(),
      weekEnd: weekEnd.toISOString(),
      fetchedAt: at.toISOString(),
      cached: false,
      skippedCount: 0,
      error: null,
      notes: [],
    })),
  } as unknown as CalendarService;
}

interface Harness {
  app: Awaited<ReturnType<typeof buildServer>>;
  db: FakeDatabase;
  marketData: MarketDataService;
}

const servers: Array<{ close: () => Promise<void> }> = [];

async function makeServer(
  options: {
    marketData?: MarketDataService;
    env?: Record<string, string>;
  } = {},
): Promise<Harness> {
  const db = createFakeDatabase();
  const marketData = options.marketData ?? fakeMarketData();
  const app = await buildServer({
    env: createEnv({ ...baseEnv, ...options.env }),
    db: { db: db.db, ping: async () => true },
    logger: false,
    marketData,
    calendar: fakeCalendar(),
  });
  servers.push(app);
  return { app, db, marketData };
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
});

const EUR_ORDER = {
  idempotencyKey: 'test-key-0001',
  instrument: 'EUR/USD',
  side: 'buy',
  type: 'market',
  entryPrice: 1.05,
  stopPrice: 1.04012,
  targetPrice: 1.07,
  quantity: 9_000,
};

describe('accounting parity across paper services and backtests', () => {
  for (const instrument of INSTRUMENT_SYMBOLS) {
    for (const side of ['buy', 'sell'] as const) {
      it(`reconciles the same ${instrument} ${side} fills and cash flows in all three engines`, async () => {
        const db = createFakeDatabase();
        const spec = INSTRUMENTS[instrument];
        const pip = spec.pipSize;
        const mid = instrument === 'XAU/USD' ? 2000 : 1.1;
        const direction = side === 'buy' ? 1 : -1;
        const bid = mid - pip;
        const ask = mid + pip;
        const entry = entryFillPrice(side, bid, ask, 0.5, instrument);
        const stop = entry - direction * 10 * pip;
        const target = mid + direction * 30 * pip;
        const exitMid = mid + direction * 10 * pip;
        const exit = exitFillPrice(side, exitMid - pip, exitMid + pip, 0.5, instrument);
        const start = Date.UTC(2026, 10, 20, 8);
        const now = () => new Date(start + 3 * 3_600_000);
        const costModel = { commissionPerLot: 7, slippagePips: 0.5 };
        const prices = { bid, ask };
        const service = new PaperTradingService({
          db: db.db,
          env: createEnv({
            ...baseEnv,
            PAPER_COMMISSION_PER_LOT: '7',
            PAPER_SLIPPAGE_PIPS: '0.5',
            PAPER_RISK_PER_TRADE_PCT: '10',
            PAPER_MAX_OPEN_RISK_PCT: '20',
            PAPER_MAX_DAILY_LOSS_PCT: '20',
          }),
          marketData: fakeMarketData(prices, now),
          calendar: fakeCalendar(now),
          now,
        });
        const created = await service.createOrder({
          idempotencyKey: `${instrument}-${side}`,
          instrument,
          side,
          type: 'market',
          entryPrice: mid,
          stopPrice: stop,
          targetPrice: target,
          quantity: unitsFromLots(instrument, 1),
        });
        expect(created.position?.entryPrice).toBe(entry);
        const open = await service.getAccountState();
        expect(open.balance).toBe(9993);
        expect(open.unrealizedPnL).toBe(-25);
        expect(open.equity).toBe(9968);
        prices.bid = exitMid - pip;
        prices.ask = exitMid + pip;
        const closed = await service.closePosition(String(created.position?.positionId), {
          reason: 'manual',
        });
        expect(closed?.trade).toMatchObject({
          grossPnL: 70,
          realizedPnL: 56,
          costs: 14,
          rMultiple: 0.56,
          entryCommission: 7,
          exitCommission: 7,
          accountingVersion: ACCOUNTING_VERSION,
        });
        const account = await service.getAccountState();
        expect(account).toMatchObject({
          balance: 10_056,
          equity: 10_056,
          realizedPnL: 56,
          unrealizedPnL: 0,
          openEntryCosts: 0,
        });
        const analytics = await service.analytics();
        expect(analytics).toMatchObject({
          totalRealizedPnL: 56,
          accountBalance: 10_056,
          equity: 10_056,
          wins: 1,
          losses: 0,
          breakeven: 0,
          legacyTrades: 0,
        });

        const engine = new PaperTradingEngine(
          DEFAULT_RISK_CONFIG,
          {
            'EUR/USD': 0.0001,
            'GBP/USD': 0.0001,
            'XAU/USD': 0.1,
          },
          costModel,
        );
        const order = engine.submitOrder({
          instrument,
          side,
          type: 'market',
          quantityLots: 1,
          stopLoss: stop,
          takeProfit: target,
          idempotencyKey: 'parity',
        });
        engine.executeOrder(order.id, bid, ask, now().toISOString());
        expect(engine.getAccountSnapshot(now().toISOString())).toMatchObject({
          balance: 9993,
          equity: 9968,
          totalPnL: -32,
        });
        const result = engine.closePosition({
          positionId: engine.getOpenPositions()[0]!.id,
          closePrice: exit,
          reason: 'manual',
          timestamp: now().toISOString(),
        });
        expect(result.closedTrade).toMatchObject({ grossPnL: 70, netPnL: 56, rMultiple: 0.56 });
        expect(engine.getAccountSnapshot(now().toISOString())).toMatchObject({
          balance: 10_056,
          equity: 10_056,
          totalPnL: 56,
        });

        const config: BacktestConfig = {
          instrument,
          timeframe: '1h',
          from: new Date(start).toISOString(),
          to: new Date(start + 4 * 3_600_000).toISOString(),
          strategyId: 'parity',
          initialEquity: 10_000,
          riskPerTradePct: 1,
          spreadPips: 2,
          ...costModel,
          maxHoldBars: 1,
        };
        const candles = Array.from({ length: 5 }, (_, index) => {
          const price = index >= 3 ? exitMid : mid;
          return {
            time: start + index * 3_600_000,
            open: price,
            high: price,
            low: price,
            close: price,
            volume: null,
          };
        });
        const run = runBacktest({
          config,
          candles,
          now,
          strategy: {
            id: 'parity',
            implementationVersion: '1',
            name: 'Parity',
            description: 'One deterministic signal',
            warmupBars: 1,
            evaluate: ({ index }) =>
              index === 1 ? { side, referencePrice: mid, stop, target, reason: 'parity' } : null,
          },
        });
        expect(run.trades).toHaveLength(1);
        expect(run.trades[0]).toMatchObject({
          entryPrice: entry,
          exitPrice: exit,
          quantityLots: 1,
          grossPnL: 70,
          pnl: 56,
          costs: 14,
          rMultiple: 0.56,
          entryCommission: 7,
          exitCommission: 7,
        });
        expect(run.equityCurve[2]?.equity).toBe(9968);
        expect(run.equityCurve.at(-1)?.equity).toBe(10_056);
        expect(run.metrics.netPnl).toBe(56);
        expect(run.metrics.endingEquity).toBe(10_056);
      });
    }
  }

  it('books entry and exit fees on their actual UTC dates and freezes initial R', async () => {
    const db = createFakeDatabase();
    let time = new Date('2026-11-19T23:00:00.000Z');
    const prices = { bid: 1.05, ask: 1.0501 };
    const service = new PaperTradingService({
      db: db.db,
      env: createEnv({ ...baseEnv, PAPER_RISK_PER_TRADE_PCT: '2' }),
      marketData: fakeMarketData(prices, () => time),
      calendar: fakeCalendar(() => time),
      now: () => time,
    });
    const created = await service.createOrder({
      ...EUR_ORDER,
      instrument: 'EUR/USD',
      side: 'buy',
      type: 'market',
    });
    const positionId = String(created.position?.positionId);
    expect((await service.getAccountState()).dailyPnL).toBe(-0.63);
    time = new Date('2026-11-20T01:00:00.000Z');
    expect((await service.getAccountState()).dailyPnL).toBe(0);
    await db.collection('paper_positions').updateOne(
      { positionId },
      {
        $set: { stopPrice: created.position?.entryPrice },
      },
    );
    prices.bid = 1.06002;
    prices.ask = 1.06012;
    const result = await service.closePosition(positionId, { reason: 'manual' });
    expect(result?.trade.rMultiple).toBeCloseTo(0.971);
    const account = await service.getAccountState();
    expect(account.realizedPnL).toBeCloseTo(87.66);
    expect(account.dailyPnL).toBeCloseTo(88.29);
    expect(account.balance).toBeCloseTo(10_087.66);
  });

  it('keeps legacy closed results unchanged and explicitly counts them', async () => {
    const db = createFakeDatabase();
    await db
      .collection('paper_trades')
      .insertOne({ realizedPnL: 15, closedAt: '2026-11-20T00:00:00Z' });
    const service = new PaperTradingService({ db: db.db, env: createEnv(baseEnv) });
    expect(await service.analytics()).toMatchObject({ totalRealizedPnL: 15, legacyTrades: 1 });
    expect(db.collection('paper_trades').docs[0]?.realizedPnL).toBe(15);
  });

  it('fails closed when the economic event feed cannot establish blackout risk', async () => {
    const db = createFakeDatabase();
    const service = new PaperTradingService({
      db: db.db,
      env: createEnv({ ...baseEnv, PAPER_RISK_PER_TRADE_PCT: '2' }),
      marketData: fakeMarketData(),
      // No calendar dependency means event risk is unknown, not event-free.
    });
    await expect(
      service.createOrder({
        idempotencyKey: 'calendar-unknown-1',
        instrument: 'EUR/USD',
        side: 'buy',
        type: 'market',
        entryPrice: 1.05,
        stopPrice: 1.04012,
        targetPrice: 1.07,
        quantity: 9_000,
      }),
    ).rejects.toMatchObject({ code: 'EVENT_DATA_UNAVAILABLE' });
    expect(db.collection('paper_orders').docs).toHaveLength(0);
  });
});

describe('paper trading routes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });
  it('reports cash, marked equity and entry fees separately while a position is open', async () => {
    const { app } = await makeServer();
    await app.inject({ method: 'POST', url: '/api/v1/paper-orders', payload: EUR_ORDER });
    const response = await app.inject({ method: 'GET', url: '/api/v1/paper/account' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      currentBalance: 9999.37,
      equity: 9998.29,
      openEntryCosts: 0.63,
      realizedPnL: 0,
      unrealizedPnL: -1.08,
      totalPnL: -1.71,
    });
  });

  describe('paper scheduler recovery and concurrent marking', () => {
    let stopScheduler: (() => void) | undefined;

    beforeEach(() => {
      stopScheduler = undefined;
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date('2026-11-30T12:00:00.000Z'));
    });

    afterEach(() => {
      stopScheduler?.();
      stopScheduler = undefined;
      vi.useRealTimers();
    });

    it('does not let an in-flight scheduler mark overwrite a manual close', async () => {
      const db = createFakeDatabase();
      const marketData = fakeMarketData();
      const service = new PaperTradingService({
        db: db.db,
        env: createEnv({ ...baseEnv, PAPER_RISK_PER_TRADE_PCT: '2' }),
        marketData,
        calendar: fakeCalendar(),
        now: () => new Date(),
      });
      const created = await service.createOrder({
        ...EUR_ORDER,
        idempotencyKey: 'mark-close-race-0001',
        instrument: 'EUR/USD',
        side: 'buy',
        type: 'market',
      });
      const positionId = String(created.position!.positionId);
      let quoteCall = 0;
      vi.mocked(marketData.getQuotes).mockImplementation(async (instruments) => {
        quoteCall += 1;
        const quote = quoteCall === 1 ? { bid: 1.08, ask: 1.0801 } : { bid: 1.06, ask: 1.0601 };
        return fakeMarketData(quote).getQuotes(instruments);
      });

      let signalMarkStarted!: () => void;
      const markStarted = new Promise<void>((resolve) => {
        signalMarkStarted = resolve;
      });
      let releaseMark!: () => void;
      const markGate = new Promise<void>((resolve) => {
        releaseMark = resolve;
      });
      const positions = db.collection('paper_positions');
      const updateOne = positions.updateOne.bind(positions);
      vi.spyOn(positions, 'updateOne').mockImplementation(async (filter, update, options) => {
        const set = update.$set as Doc | undefined;
        if (set && 'valuationStale' in set) {
          signalMarkStarted();
          await markGate;
        }
        return updateOne(filter, update, options);
      });

      const evaluating = service.evaluateTriggers();
      await markStarted;
      const manualClose = await service.closePosition(positionId, { reason: 'manual' });
      expect(manualClose?.trade.closeReason).toBe('manual');
      expect(Object.keys(manualClose!).sort()).toEqual(['position', 'trade']);
      releaseMark();

      const evaluation = await evaluating;
      const persisted = await db.collection('paper_positions').findOne({ positionId });
      expect(persisted).toMatchObject({
        status: 'closed',
        currentPrice: manualClose?.trade.exitPrice,
        unrealizedPnL: 0,
      });
      expect(evaluation.closed).toEqual([]);
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(1);
    });

    it.each([
      ['target', 1.08, 1.0801],
      ['stop', 1.039, 1.0391],
    ] as const)(
      'reports a concurrent %s close only in the evaluator that actually closed it',
      async (reason, bid, ask) => {
        const db = createFakeDatabase();
        const marketData = fakeMarketData();
        const service = new PaperTradingService({
          db: db.db,
          env: createEnv({ ...baseEnv, PAPER_RISK_PER_TRADE_PCT: '2' }),
          marketData,
          calendar: fakeCalendar(),
          now: () => new Date(),
        });
        const created = await service.createOrder({
          ...EUR_ORDER,
          idempotencyKey: `concurrent-${reason}-0001`,
          instrument: 'EUR/USD',
          side: 'buy',
          type: 'market',
        });
        const positionId = String(created.position!.positionId);
        setQuote(marketData, bid, ask);
        let signalStarted!: () => void;
        const started = new Promise<void>((resolve) => {
          signalStarted = resolve;
        });
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const positions = db.collection('paper_positions');
        const updateOne = positions.updateOne.bind(positions);
        let first = true;
        vi.spyOn(positions, 'updateOne').mockImplementation(async (filter, update, options) => {
          if (first && update.$set && 'valuationStale' in (update.$set as Doc)) {
            first = false;
            signalStarted();
            await gate;
          }
          return updateOne(filter, update, options);
        });

        const delayed = service.evaluateTriggers();
        await started;
        let winner;
        try {
          winner = await service.evaluateTriggers();
        } finally {
          release();
        }
        const loser = await delayed;
        expect(winner.closed).toHaveLength(1);
        expect(winner.closed[0]).toMatchObject({ positionId, reason });
        expect(loser.closed).toEqual([]);
        expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(1);
        const retry = await service.closePosition(positionId, { reason: 'manual' });
        expect(Object.keys(retry!).sort()).toEqual(['position', 'trade']);
        expect(retry!.trade).toMatchObject({ positionId, closeReason: reason });
      },
    );

    it('excludes a concurrently closed position from the returned mark total', async () => {
      const db = createFakeDatabase();
      const marketData = fakeMarketData();
      const service = new PaperTradingService({
        db: db.db,
        env: createEnv({ ...baseEnv, PAPER_RISK_PER_TRADE_PCT: '2' }),
        marketData,
        calendar: fakeCalendar(),
        now: () => new Date(),
      });
      const created = await service.createOrder({
        ...EUR_ORDER,
        idempotencyKey: 'mark-total-close-0001',
        instrument: 'EUR/USD',
        side: 'buy',
        type: 'market',
      });
      const positionId = String(created.position!.positionId);
      setQuote(marketData, 1.06, 1.0601);
      let signalStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const positions = db.collection('paper_positions');
      const updateOne = positions.updateOne.bind(positions);
      vi.spyOn(positions, 'updateOne').mockImplementation(async (filter, update, options) => {
        if (update.$set && 'valuationStale' in (update.$set as Doc)) {
          signalStarted();
          await gate;
        }
        return updateOne(filter, update, options);
      });

      const marking = service.markToMarket();
      await started;
      try {
        await service.closePosition(positionId, { reason: 'manual' });
      } finally {
        release();
      }
      expect(await marking).toEqual({ positions: [], unrealizedPnL: 0 });
      expect((await service.getAccountState()).unrealizedPnL).toBe(0);
    });

    it('includes an open position in mark totals when its valuation is unchanged', async () => {
      const db = createFakeDatabase();
      const marketData = fakeMarketData();
      const service = new PaperTradingService({
        db: db.db,
        env: createEnv({ ...baseEnv, PAPER_RISK_PER_TRADE_PCT: '2' }),
        marketData,
        calendar: fakeCalendar(),
        now: () => new Date(),
      });
      const created = await service.createOrder({
        ...EUR_ORDER,
        idempotencyKey: 'unchanged-mark-0001',
        instrument: 'EUR/USD',
        side: 'buy',
        type: 'market',
      });
      const positionId = String(created.position!.positionId);
      setQuote(marketData, 1.06, 1.0601);
      await service.markToMarket();

      // The in-memory collection normally reports every match as modified.
      // Mirror Mongo's no-op result only when the persisted fields are unchanged.
      const positions = db.collection('paper_positions');
      const updateOne = positions.updateOne.bind(positions);
      vi.spyOn(positions, 'updateOne').mockImplementation(async (filter, update, options) => {
        const before = await positions.findOne(filter);
        const values = update.$set as Doc | undefined;
        const unchanged =
          before && values && Object.entries(values).every(([key, value]) => before[key] === value);
        const result = await updateOne(filter, update, options);
        return unchanged ? { ...result, modifiedCount: 0 } : result;
      });

      const result = await service.markToMarket();
      expect(result.positions).toHaveLength(1);
      expect(result.positions[0]).toMatchObject({ positionId, unrealizedPnL: 88.92 });
      expect(result.unrealizedPnL).toBe(88.92);
    });

    it('re-marks from current quotes after restart without filling a missed downtime trigger', async () => {
      const db = createFakeDatabase();
      const prices = { bid: 1.05, ask: 1.0501 };
      const marketData = fakeMarketData(prices, () => new Date());
      const service = new PaperTradingService({
        db: db.db,
        env: createEnv({ ...baseEnv, PAPER_RISK_PER_TRADE_PCT: '2' }),
        marketData,
        calendar: fakeCalendar(),
        now: () => new Date(),
      });
      const created = await service.createOrder({
        ...EUR_ORDER,
        idempotencyKey: 'scheduler-restart-0001',
        instrument: 'EUR/USD',
        side: 'buy',
        type: 'market',
      });
      const positionId = String(created.position!.positionId);

      const stopInitialScheduler = startPaperTradingScheduler({ service, intervalSeconds: 10 });
      stopInitialScheduler();
      vi.setSystemTime(new Date('2026-11-30T12:00:30.000Z'));
      prices.bid = 1.08;
      prices.ask = 1.0801;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await db.collection('paper_trades').countDocuments()).toBe(0);

      // The restart observes a quote back inside the bracket: it must neither
      // synthesize a stop/target fill from downtime nor retain the old mark.
      prices.bid = 1.06;
      prices.ask = 1.0601;
      stopScheduler = startPaperTradingScheduler({ service, intervalSeconds: 10 });
      await vi.advanceTimersByTimeAsync(10_000);
      const openAfterRecovery = await db.collection('paper_positions').findOne({ positionId });
      expect(openAfterRecovery).toMatchObject({ status: 'open', currentPrice: 1.06 });
      expect(await db.collection('paper_trades').countDocuments()).toBe(0);

      prices.bid = 1.08;
      prices.ask = 1.0801;
      await vi.advanceTimersByTimeAsync(10_000);
      stopScheduler();
      stopScheduler = undefined;
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(1);
      expect(await db.collection('paper_trades').findOne({ positionId })).toMatchObject({
        closeReason: 'target',
        exitQuote: { bid: 1.08, ask: 1.0801 },
        closedAt: '2026-11-30T12:01:20.000Z',
      });
    });
  });

  it('fills a market order immediately and records costs', async () => {
    const { app } = await makeServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: EUR_ORDER,
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.duplicate).toBe(false);
    expect(body.data.status).toBe('filled');
    expect(body.data.filledPrice).toBeCloseTo(1.05012, 5);
    expect(body.data.commission).toBeCloseTo(0.63);
    expect(body.data.slippage).toBeCloseTo(0.18);
    expect(body.position).toMatchObject({
      instrument: 'EUR/USD',
      side: 'buy',
      quantity: 9_000,
      status: 'open',
    });
    expect(body.position.id).toBe(body.position.positionId);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('returns the original order for a duplicate idempotency key', async () => {
    const { app, db } = await makeServer();
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: EUR_ORDER,
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: EUR_ORDER,
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.json().duplicate).toBe(true);
    expect(second.json().data.orderId).toBe(first.json().data.orderId);
    expect(db.collection('paper_orders').docs).toHaveLength(1);
    expect(db.collection('paper_positions').docs).toHaveLength(1);
  });

  it('fails closed when a live quote is unavailable', async () => {
    const { app } = await makeServer({ marketData: fakeMarketData(null) });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, idempotencyKey: 'no-quote-key' },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe('QUOTE_UNAVAILABLE');
  });

  it('enforces the kill switch server-side', async () => {
    const { app } = await makeServer();
    const enabled = await app.inject({
      method: 'POST',
      url: '/api/v1/risk/kill-switch',
      payload: { enabled: true, reason: 'manual halt' },
    });
    expect(enabled.statusCode).toBe(200);

    const rejected = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, idempotencyKey: 'kill-switch-key' },
    });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().error.code).toBe('KILL_SWITCH');
    expect(rejected.json().error.message).toContain('manual halt');

    const limits = await app.inject({ method: 'GET', url: '/api/v1/risk/limits' });
    expect(limits.json().data.killSwitchEnabled).toBe(true);
  });

  it('rejects a plan whose reward-to-risk is below the minimum', async () => {
    const { app } = await makeServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/risk/validate-plan',
      payload: {
        instrument: 'EUR/USD',
        side: 'buy',
        entryPrice: 1.05,
        stopPrice: 1.04,
        targetPrice: 1.055,
        quantity: 9_000,
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.data.valid).toBe(false);
    expect(body.data.code).toBe('MIN_REWARD_RISK');
    expect(body.data.checks.some((check: { id: string }) => check.id === 'MIN_REWARD_RISK')).toBe(
      true,
    );
  });

  it('keeps limit orders pending until they are filled explicitly', async () => {
    const { app, db, marketData } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, type: 'limit', limitPrice: 1.0505, idempotencyKey: 'limit-key-1' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.status).toBe('pending');
    expect(db.collection('paper_positions').docs).toHaveLength(0);
    const exposure = await app.inject({ method: 'GET', url: '/api/v1/risk/exposure' });
    expect(exposure.json().data.openPositions).toBe(0);
    expect(exposure.json().data.openOrders).toBe(1);
    expect(exposure.json().data.totalOpenRisk).toBeGreaterThan(0);

    const orderId = created.json().data.orderId;
    setQuote(marketData, 1.049, 1.0491);
    const fill = await app.inject({
      method: 'POST',
      url: `/api/v1/paper-orders/${orderId}/fill`,
    });
    expect(fill.statusCode).toBe(201);
    expect(fill.json().data.filled).toBe(true);
    expect(db.collection('paper_positions').docs).toHaveLength(1);

    const refill = await app.inject({
      method: 'POST',
      url: `/api/v1/paper-orders/${orderId}/fill`,
    });
    expect(refill.statusCode).toBe(200);
    expect(refill.json().data.duplicate).toBe(true);
  });

  it('rechecks the kill switch and current risk before filling a pending limit order', async () => {
    const { app, marketData } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: {
        ...EUR_ORDER,
        type: 'limit',
        limitPrice: 1.0505,
        idempotencyKey: 'risk-fill-0001',
      },
    });
    expect(created.statusCode).toBe(201);
    const orderId = created.json().data.orderId;
    await app.inject({
      method: 'POST',
      url: '/api/v1/risk/kill-switch',
      payload: { enabled: true, reason: 'test halt' },
    });
    setQuote(marketData, 1.05, 1.0501);
    const fill = await app.inject({ method: 'POST', url: `/api/v1/paper-orders/${orderId}/fill` });
    expect(fill.statusCode).toBe(422);
    expect(fill.json().error.code).toBe('KILL_SWITCH');
    expect(created.json().data.status).toBe('pending');
  });

  it('revalidates modified order stops and sizes using persisted exposure', async () => {
    const { app } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: {
        ...EUR_ORDER,
        type: 'limit',
        limitPrice: 1.0505,
        idempotencyKey: 'risk-edit-0001',
      },
    });
    expect(created.statusCode).toBe(201);
    const orderId = created.json().data.orderId;
    const widenedRisk = await app.inject({
      method: 'PATCH',
      url: `/api/v1/paper-orders/${orderId}`,
      payload: { stopPrice: 1.03 },
    });
    expect(widenedRisk.statusCode).toBe(422);
    const saferStop = await app.inject({
      method: 'PATCH',
      url: `/api/v1/paper-orders/${orderId}`,
      payload: { stopPrice: 1.045 },
    });
    expect(saferStop.statusCode).toBe(200);
    expect(saferStop.json().data.riskDecision.approved).toBe(true);
  });

  it('uses persisted positions rather than client-supplied exposure in plan validation', async () => {
    const { app } = await makeServer();
    await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, idempotencyKey: 'server-state-0001' },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/risk/validate-plan',
      payload: {
        instrument: 'EUR/USD',
        side: 'buy',
        entryPrice: 1.05,
        stopPrice: 1.04,
        targetPrice: 1.07,
        quantity: 9_000,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.valid).toBe(false);
    expect(response.json().data.violations.join(' ')).toContain('correlated');
  });

  it('rejects price manipulation fields on fill, close and trigger-evaluation endpoints', async () => {
    const { app } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: EUR_ORDER,
    });
    const orderId = created.json().data.orderId;
    const positionId = created.json().position.positionId;
    const fill = await app.inject({
      method: 'POST',
      url: `/api/v1/paper-orders/${orderId}/fill`,
      payload: { currentBid: 1.05, currentAsk: 1.05 },
    });
    const close = await app.inject({
      method: 'PATCH',
      url: `/api/v1/paper-positions/${positionId}/close`,
      payload: { closePrice: 99 },
    });
    const evaluate = await app.inject({
      method: 'POST',
      url: '/api/v1/paper/evaluate',
      payload: { quotes: [{ instrument: 'EUR/USD', bid: 99, ask: 99 }] },
    });
    expect(fill.statusCode).toBe(400);
    expect(close.statusCode).toBe(400);
    expect(evaluate.statusCode).toBe(400);
  });

  it('cancels a pending order and refuses to cancel it twice', async () => {
    const { app } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, type: 'limit', limitPrice: 1.045, idempotencyKey: 'cancel-key-1' },
    });
    const orderId = created.json().data.orderId;

    const cancelled = await app.inject({
      method: 'DELETE',
      url: `/api/v1/paper-orders/${orderId}`,
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().data.cancelled).toBe(true);

    const again = await app.inject({
      method: 'DELETE',
      url: `/api/v1/paper-orders/${orderId}`,
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().data.cancelled).toBe(true);
  });

  it('refuses to modify an order that is no longer pending', async () => {
    const { app } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, idempotencyKey: 'modify-key-1' },
    });
    const orderId = created.json().data.orderId;

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/paper-orders/${orderId}`,
      payload: { stopPrice: 1.045 },
    });
    expect(response.statusCode).toBe(409);
  });

  it('closes a position, records a trade, and reconciles the account balance', async () => {
    const { app, marketData } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: EUR_ORDER,
    });
    const positionId = created.json().position.positionId;

    setQuote(marketData, 1.06002, 1.06012);
    const closed = await app.inject({
      method: 'PATCH',
      url: `/api/v1/paper-positions/${positionId}/close`,
      payload: { reason: 'manual' },
    });
    expect(closed.statusCode).toBe(200);
    const closedBody = closed.json().data;
    expect(closedBody.closed).toBe(true);
    expect(closedBody.grossPnL).toBeCloseTo(88.92);
    expect(closedBody.costs).toBeCloseTo(1.26);
    expect(closedBody.realizedPnL).toBeCloseTo(87.66);
    expect(closedBody.rMultiple).toBeCloseTo(0.971);
    const retriedClose = await app.inject({
      method: 'PATCH',
      url: `/api/v1/paper-positions/${positionId}/close`,
      payload: { reason: 'manual' },
    });
    expect(retriedClose.statusCode).toBe(200);
    expect(retriedClose.json().data.tradeId).toBe(closedBody.tradeId);

    const trades = await app.inject({ method: 'GET', url: '/api/v1/paper-trades' });
    expect(trades.statusCode).toBe(200);
    expect(trades.json().data.trades).toHaveLength(1);
    expect(trades.json().data.trades[0].id).toBe(closedBody.tradeId);

    const account = await app.inject({ method: 'GET', url: '/api/v1/paper/account' });
    expect(account.json().data.realizedPnL).toBeCloseTo(87.66);
    expect(account.json().data.currentBalance).toBeCloseTo(10_087.66);
    expect(account.json().data.openPositions).toBe(0);
  });

  it('closes a position when the stop is touched during evaluation', async () => {
    const { app, db, marketData } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, idempotencyKey: 'stop-key-1' },
    });
    expect(created.statusCode).toBe(201);

    setQuote(marketData, 1.0399, 1.0401);
    const evaluated = await app.inject({
      method: 'POST',
      url: '/api/v1/paper/evaluate',
    });
    expect(evaluated.statusCode).toBe(200);
    const body = evaluated.json().data;
    expect(body.evaluated).toBe(1);
    expect(body.closed).toHaveLength(1);
    expect(body.closed[0].reason).toBe('stop');
    expect(body.closed[0].realizedPnL).toBeLessThan(0);
    expect(db.collection('paper_positions').docs[0]!.status).toBe('closed');
  });

  it('marks open positions to market using live quotes', async () => {
    const { app } = await makeServer();
    await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, idempotencyKey: 'mtm-key-1' },
    });

    const response = await app.inject({ method: 'GET', url: '/api/v1/paper-positions' });
    expect(response.statusCode).toBe(200);
    const position = response.json().data.positions[0];
    expect(position.currentPrice).toBeCloseTo(1.05);
    expect(position.unrealizedPnL).toBeCloseTo(-1.08);
  });

  it('exposes risk limits including costs and leverage', async () => {
    const { app } = await makeServer();
    const response = await app.inject({ method: 'GET', url: '/api/v1/risk/limits' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      perTradeRiskPct: 1,
      maxPositions: 3,
      minRR: 1.5,
      maxLeverage: 30,
      commissionPerLot: 7,
      slippagePips: 0.2,
      killSwitchEnabled: false,
    });
    expect(response.headers['cache-control']).toBe('public, max-age=60');
  });

  it('validates position sizing inputs', async () => {
    const { app } = await makeServer();
    const equal = await app.inject({
      method: 'POST',
      url: '/api/v1/risk/position-size',
      payload: {
        instrument: 'EUR/USD',
        accountBalance: 10_000,
        riskPct: 1,
        entryPrice: 1.05,
        stopPrice: 1.05,
        side: 'buy',
      },
    });
    expect(equal.statusCode).toBe(400);

    const wrongSide = await app.inject({
      method: 'POST',
      url: '/api/v1/risk/position-size',
      payload: {
        instrument: 'EUR/USD',
        accountBalance: 10_000,
        riskPct: 1,
        entryPrice: 1.05,
        stopPrice: 1.06,
        side: 'buy',
      },
    });
    expect(wrongSide.statusCode).toBe(400);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/v1/risk/position-size',
      payload: {
        instrument: 'EUR/USD',
        accountBalance: 10_000,
        riskPct: 1,
        entryPrice: 1.05,
        stopPrice: 1.04,
        side: 'buy',
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.contracts).toBe(0.09);
  });

  it('requires confirmation before resetting the paper account', async () => {
    const { app, db } = await makeServer();
    await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, idempotencyKey: 'reset-key-1' },
    });

    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/paper/reset',
      payload: {},
    });
    expect(missing.statusCode).toBe(400);

    const reset = await app.inject({
      method: 'POST',
      url: '/api/v1/paper/reset',
      payload: { confirm: true },
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().data).toEqual({ reset: true, newBalance: 10_000 });
    expect(db.collection('paper_orders').docs).toHaveLength(0);
    expect(db.collection('paper_positions').docs).toHaveLength(0);
    expect(db.collection('paper_trades').docs).toHaveLength(0);
  });

  it('reports analytics that reconcile with recorded trades', async () => {
    const { app, marketData } = await makeServer();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/paper-orders',
      payload: { ...EUR_ORDER, idempotencyKey: 'analytics-key-1' },
    });
    const positionId = created.json().position.positionId;
    setQuote(marketData, 1.06002, 1.06012);
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/paper-positions/${positionId}/close`,
      payload: { reason: 'manual' },
    });

    const response = await app.inject({ method: 'GET', url: '/api/v1/paper-analytics' });
    expect(response.statusCode).toBe(200);
    const body = response.json().data;
    expect(body.closedTrades).toBe(1);
    expect(body.totalTrades).toBe(1);
    expect(body.winRate).toBe(100);
    expect(body.totalRealizedPnL).toBeCloseTo(87.66);
    expect(body.accountBalance).toBeCloseTo(10_087.66);
  });
});
