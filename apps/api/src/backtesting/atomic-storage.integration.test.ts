import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { BSON, MongoClient, type Db } from 'mongodb';
import type { MarketDataService } from '@atc/market-data';
import type { Candle } from '@atc/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerBacktestRoutes } from './routes.js';

// The caller must provision a disposable loopback replica set and insert the
// matching marker into admin.atc_backtest_test_owner before enabling this test.
const uri = process.env.BACKTEST_TEST_MONGO_URI;
const setName = process.env.BACKTEST_TEST_REPLICA_SET;
const ownerToken = process.env.BACKTEST_TEST_OWNER_TOKEN;
const integration = uri && setName && ownerToken ? describe : describe.skip;

const start = Date.UTC(2020, 0, 1);
const day = 86_400_000;
const candles: Candle[] = Array.from({ length: 4 }, (_, index) => ({
  time: start + index * day,
  open: 100,
  high: 101,
  low: 99,
  close: 100,
  volume: null,
  complete: true,
}));
const marketData = {
  getCandles: async () => ({
    cached: false,
    series: {
      instrument: 'XAU/USD',
      timeframe: '1d',
      provider: { id: 'fixture', displayName: 'Fixture', quality: 'reference' },
      candles,
      fetchedAt: '2020-01-10T00:00:00.000Z',
      from: '2020-01-01T00:00:00.000Z',
      to: '2020-01-04T00:00:00.000Z',
      quality: 'reference',
      proxy: false,
      duplicatesRemoved: 0,
      gaps: [],
      notes: [],
    },
  }),
} as unknown as MarketDataService;

const request = {
  instrument: 'XAU/USD',
  timeframe: '1d',
  from: '2020-01-01T00:00:00.000Z',
  to: '2020-01-04T00:00:00.000Z',
  strategyId: 'ema-trend',
};

integration('backtest storage against an owned MongoDB replica set', () => {
  let client: MongoClient;
  let db: Db;
  const app = Fastify({ logger: false });
  const errors: unknown[] = [];
  const commands: Array<{ name: string; session: string; transaction: string }> = [];
  const databaseName = `atc_bt_test_${randomUUID().replaceAll('-', '')}`;

  beforeAll(async () => {
    const url = new URL(uri!);
    if (
      url.protocol !== 'mongodb:' ||
      url.hostname !== '127.0.0.1' ||
      !url.port ||
      url.port === '27017' ||
      url.username ||
      url.password ||
      (url.pathname !== '/' && url.pathname !== '') ||
      !/^atc_bt_[a-f0-9]{16}$/.test(setName!) ||
      !/^[a-f0-9]{32}$/.test(ownerToken!) ||
      url.searchParams.get('replicaSet') !== setName ||
      url.searchParams.get('directConnection') !== 'true'
    ) {
      throw new Error('An explicitly owned disposable loopback replica set is required');
    }
    client = new MongoClient(uri!, { serverSelectionTimeoutMS: 5000, monitorCommands: true });
    client.on('commandStarted', (event) => {
      const command = event.command;
      if (
        event.databaseName === databaseName &&
        ((event.commandName === 'update' && command.update === 'backtest_capacity') ||
          (event.commandName === 'insert' && command.insert === 'backtest_runs')) &&
        command.autocommit === false
      ) {
        commands.push({
          name: event.commandName,
          session: command.lsid.id.buffer.toString('hex'),
          transaction: command.txnNumber.toString(),
        });
      }
    });
    await client.connect();
    const admin = client.db('admin');
    const hello = await admin.command({ hello: 1 });
    if (
      hello.setName !== setName ||
      !hello.isWritablePrimary ||
      !(await admin.collection('atc_backtest_test_owner').findOne({ token: ownerToken }))
    ) {
      throw new Error('Refusing to use a replica set without the expected ownership marker');
    }
    db = client.db(databaseName);
    if ((await db.listCollections().toArray()).length !== 0) {
      throw new Error('Refusing to use a nonempty test database');
    }
    await db.collection('atc_backtest_owner').insertOne({ token: ownerToken });
    await db.createCollection('backtest_runs', {
      validator: { $jsonSchema: { required: ['testOnlyAllowInsert'] } },
      validationLevel: 'strict',
      validationAction: 'error',
    });
    await db
      .collection<{ _id: string; count: number; bytes: number }>('backtest_capacity')
      .insertOne({
        _id: 'pinned-runs-v1',
        count: 7,
        bytes: 12345,
      });
    app.setErrorHandler((error, _request, reply) => {
      errors.push(error);
      reply.code(500).send({ error: 'storage failed' });
    });
    await registerBacktestRoutes(app, { db, marketData });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await client?.close();
    // No database is dropped here; the caller owns and removes the container.
  });

  it('rolls back both capacity counters on validation failure, then commits the retry', async () => {
    const failed = await app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request });
    expect(failed.statusCode).toBe(500);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 121 });
    expect(
      await db
        .collection<{ _id: string; count: number; bytes: number }>('backtest_capacity')
        .findOne({ _id: 'pinned-runs-v1' }),
    ).toMatchObject({ count: 7, bytes: 12345 });
    expect(await db.collection('backtest_runs').countDocuments()).toBe(0);

    await db.command({ collMod: 'backtest_runs', validator: {} });
    const retry = await app.inject({ method: 'POST', url: '/api/v1/backtests', payload: request });
    expect(retry.statusCode).toBe(201);
    const run = await db.collection('backtest_runs').findOne({ runId: retry.json().data.runId });
    expect(run).not.toBeNull();
    expect(await db.collection('backtest_runs').countDocuments()).toBe(1);
    const { _id, ...withoutId } = run!;
    expect(
      await db
        .collection<{ _id: string; count: number; bytes: number }>('backtest_capacity')
        .findOne({ _id: 'pinned-runs-v1' }),
    ).toMatchObject({ count: 8, bytes: 12345 + BSON.calculateObjectSize(withoutId) + 32 });

    const inserts = commands.filter((command) => command.name === 'insert');
    const updates = commands.filter((command) => command.name === 'update');
    expect(inserts).toHaveLength(2);
    for (const insert of inserts) {
      expect(updates).toContainEqual({ ...insert, name: 'update' });
    }
  });
});
