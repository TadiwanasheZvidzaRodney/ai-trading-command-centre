import { createEnv } from '@atc/config';
import type { MarketDataService } from '@atc/market-data';
import { MongoClient } from 'mongodb';
import { afterAll, describe, expect, it } from 'vitest';
import { PaperTradingService } from '../paper-trading/service.js';
import { ensureIndexes } from './indexes.js';
import { migratePaperLifecycle } from './paper-migrations.js';

const uri = process.env.MONGODB_TEST_URI;
const run = uri ? describe : describe.skip;
const client = uri ? new MongoClient(uri) : null;
const dbName = `atc_paper_lifecycle_${process.pid}`;
let db: ReturnType<NonNullable<typeof client>['db']> | undefined;

afterAll(async () => {
  if (client) {
    if (db) await db.dropDatabase();
    await client.close();
  }
});

run('paper lifecycle against a real MongoDB replica set', () => {
  it('commits idempotent create, concurrent close, and concurrent limit fill atomically', async () => {
    await client!.connect();
    db = client!.db(dbName);
    await migratePaperLifecycle(db);
    await ensureIndexes(db);

    let mid = 1.05;
    const now = () => new Date();
    const marketData = {
      getQuotes: async (symbols: readonly string[]) => ({
        fetchedAt: now().toISOString(),
        errors: [],
        quotes: symbols.map((instrument) => {
          const provider = { id: 'replica-set-fixture', displayName: 'Fixture', quality: 'reference' as const };
          return {
            instrument,
            bid: mid,
            ask: mid + 0.0001,
            mid: mid + 0.00005,
            spread: 0.0001,
            provider,
            observedAt: now().toISOString(),
            fetchedAt: now().toISOString(),
            ageSeconds: 0,
            stale: false,
            quality: 'reference' as const,
            proxy: false,
            cached: false,
          };
        }),
      }),
    } as unknown as MarketDataService;
    const calendar = {
      getCalendar: async () => ({ events: [], error: null }),
    } as never;
    const service = new PaperTradingService({
      db,
      env: createEnv({
        NODE_ENV: 'test',
        MONGODB_URI: uri!,
        SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
        AUTH_MODE: 'disabled',
        LIVE_TRADING_ENABLED: 'false',
        PAPER_RISK_PER_TRADE_PCT: '2',
      }),
      marketData,
      calendar,
    });

    const marketInput = {
      idempotencyKey: 'replica-set-market-0001',
      instrument: 'EUR/USD' as const,
      side: 'buy' as const,
      type: 'market' as const,
      entryPrice: 1.05,
      stopPrice: 1.04,
      targetPrice: 1.08,
      quantity: 9000,
    };
    const [created, retried] = await Promise.all([
      service.createOrder(marketInput), service.createOrder(marketInput),
    ]);
    expect(created.order.orderId).toBe(retried.order.orderId);
    expect(await db.collection('paper_orders').countDocuments({ idempotencyKey: marketInput.idempotencyKey })).toBe(1);
    expect(await db.collection('paper_positions').countDocuments({ orderId: created.order.orderId })).toBe(1);

    mid = 1.06;
    const positionId = String(created.position?.positionId ?? retried.position?.positionId);
    const closes = await Promise.all([
      service.closePosition(positionId, { reason: 'manual' }),
      service.closePosition(positionId, { reason: 'manual' }),
    ]);
    expect(closes[0]?.trade.tradeId).toBe(closes[1]?.trade.tradeId);
    expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(1);

    mid = 1.05;
    const limitInput = {
      ...marketInput,
      idempotencyKey: 'replica-set-limit-0001',
      type: 'limit' as const,
      limitPrice: 1.0505,
    };
    const pending = await service.createOrder(limitInput);
    const orderId = String(pending.order.orderId);
    const fills = await Promise.all([service.fillOrder(orderId), service.fillOrder(orderId)]);
    expect(fills.map((result) => result.duplicate).sort()).toEqual([false, true]);
    expect(await db.collection('paper_positions').countDocuments({ orderId })).toBe(1);
    expect((await db.collection('paper_orders').findOne({ orderId }))?.lifecycleState).toBe('complete');
  });
});
