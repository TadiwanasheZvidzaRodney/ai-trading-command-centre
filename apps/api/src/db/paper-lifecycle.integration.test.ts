import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createEnv } from '@atc/config';
import type { CalendarService } from '@atc/economic-calendar';
import type { MarketDataService } from '@atc/market-data';
import { MongoClient, type Db } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PaperTradingService } from '../paper-trading/service.js';
import { ensureIndexes } from './indexes.js';
import { migratePaperLifecycle } from './paper-migrations.js';

// Only an explicitly provisioned disposable local replica set is acceptable.
// Example: MONGODB_TEST_URI=mongodb://127.0.0.1:PORT/?directConnection=true&replicaSet=task014rs
const uri = process.env.MONGODB_TEST_URI;
const run = uri ? describe : describe.skip;
const instant = new Date('2026-11-30T12:00:00.000Z');
const now = () => instant;
const marketInput = {
  idempotencyKey: 'market-0001',
  instrument: 'EUR/USD' as const,
  side: 'buy' as const,
  type: 'market' as const,
  entryPrice: 1.05,
  stopPrice: 1.04,
  targetPrice: 1.08,
  quantity: 9000,
};

run('paper lifecycle against a disposable MongoDB replica set', () => {
  let client: MongoClient;
  let db: Db | undefined;
  let name: string;
  let token: string;
  let service: PaperTradingService;
  let bid: number;

  function makeFixtures() {
    const marketData = {
      getQuotes: async (symbols: readonly string[]) => ({
        fetchedAt: now().toISOString(),
        errors: [],
        quotes: symbols.map((instrument) => ({
          instrument,
          bid,
          ask: bid + 0.0001,
          mid: bid + 0.00005,
          spread: 0.0001,
          provider: { id: 'fixture', displayName: 'Fixture', quality: 'reference' as const },
          observedAt: now().toISOString(),
          fetchedAt: now().toISOString(),
          ageSeconds: 0,
          stale: false,
          quality: 'reference' as const,
          proxy: false,
          cached: false,
        })),
      }),
    } as unknown as MarketDataService;
    const calendar = {
      getCalendar: async () => ({
        events: [
          {
            id: 'low-event',
            externalId: 'low-event',
            title: 'Low-impact USD release',
            currency: 'USD',
            country: 'USD',
            impact: 'low',
            scheduledAt: '2026-12-01T12:00:00.000Z',
            forecast: null,
            previous: null,
            actual: null,
            source: 'forexfactory',
            fetchedAt: now().toISOString(),
            instruments: ['EUR/USD'],
          },
        ],
        provider: {
          id: 'forexfactory',
          displayName: 'Fixture',
          quality: 'reference',
          note: 'fixture',
        },
        weekStart: '2026-11-29T00:00:00.000Z',
        weekEnd: '2026-12-06T00:00:00.000Z',
        fetchedAt: now().toISOString(),
        cached: false,
        skippedCount: 0,
        error: null,
        notes: [],
      }),
    } as unknown as CalendarService;
    return { marketData, calendar };
  }

  function makeService(): PaperTradingService {
    const { marketData, calendar } = makeFixtures();
    return new PaperTradingService({
      db: db!,
      env: createEnv({
        NODE_ENV: 'test',
        MONGODB_URI: uri!,
        MONGODB_DB: name,
        SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
        AUTH_MODE: 'disabled',
        LIVE_TRADING_ENABLED: 'false',
        ENABLE_SCHEDULER: 'false',
        PAPER_RISK_PER_TRADE_PCT: '2',
      }),
      marketData,
      calendar,
      now,
    });
  }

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
      url.searchParams.get('replicaSet') !== 'task014rs' ||
      url.searchParams.get('directConnection') !== 'true'
    )
      throw new Error(
        'Tests require an uncredentialed disposable local task014rs replica set on a non-default port',
      );
    client = new MongoClient(uri!, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    const hello = await client.db('admin').command({ hello: 1 });
    if (hello.setName !== 'task014rs' || !hello.isWritablePrimary) {
      throw new Error('Disposable test replica set is not a writable primary');
    }
  });

  beforeEach(async () => {
    token = randomUUID();
    name = `task014_paper_${token.replaceAll('-', '')}`;
    db = client.db(name);
    if ((await db.listCollections().toArray()).length !== 0) {
      db = undefined;
      throw new Error('Refusing to use a nonempty test database');
    }
    await db.collection('task014_owner').insertOne({ token });
    await migratePaperLifecycle(db);
    await ensureIndexes(db);
    bid = 1.05;
    service = makeService();
  });

  afterEach(async () => {
    if (!db) return;
    // Drop exactly the unique database created by this test, only after ownership checks.
    if (
      db.databaseName !== name ||
      !/^task014_paper_[a-f0-9]{32}$/.test(name) ||
      !(await db.collection('task014_owner').findOne({ token }))
    ) {
      throw new Error('Refusing to drop an unowned database');
    }
    await db.dropDatabase();
    db = undefined;
  });

  afterAll(async () => {
    await client?.close();
  });

  it('creates and closes once under duplicate concurrent requests and reconciles the account', async () => {
    const results = await Promise.all([
      service.createOrder(marketInput),
      service.createOrder(marketInput),
    ]);
    expect(results.map((result) => result.duplicate).sort()).toEqual([false, true]);
    expect(results[0]!.order.orderId).toBe(results[1]!.order.orderId);
    const orderId = results[0]!.order.orderId;
    const positionId = results[0]!.position!.positionId as string;
    expect(await db!.collection('paper_orders').countDocuments({ orderId })).toBe(1);
    expect(await db!.collection('paper_positions').countDocuments({ orderId })).toBe(1);
    expect(await service.getAccountState()).toMatchObject({
      balance: 9999.37,
      equity: 9998.29,
      openEntryCosts: 0.63,
      unrealizedPnL: -1.08,
    });

    bid = 1.06;
    const closes = await Promise.all([
      service.closePosition(positionId, { reason: 'manual' }),
      service.closePosition(positionId, { reason: 'manual' }),
    ]);
    expect(closes[0]!.trade.tradeId).toBe(closes[1]!.trade.tradeId);
    expect(await db!.collection('paper_trades').countDocuments({ positionId })).toBe(1);
    expect(await db!.collection('paper_orders').findOne({ orderId })).toMatchObject({
      status: 'closed',
      lifecycleState: 'closed',
      positionId,
    });
    expect(await service.getAccountState()).toMatchObject({
      balance: 10087.48,
      equity: 10087.48,
      realizedPnL: 87.48,
      openEntryCosts: 0,
      unrealizedPnL: 0,
      openPositions: [],
      openOrders: [],
    });
    const retry = await makeService().createOrder(marketInput);
    expect(retry.duplicate).toBe(true);
    expect(retry.order.orderId).toBe(orderId);
  });

  it('serializes competing exposure approvals against the correlation gate', async () => {
    const outcomes = await Promise.allSettled([
      service.createOrder(marketInput),
      service.createOrder({ ...marketInput, idempotencyKey: 'market-0002' }),
    ]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejection = outcomes.find((result) => result.status === 'rejected');
    expect(rejection).toMatchObject({ status: 'rejected', reason: { code: 'CORRELATION_LIMIT' } });
    expect(await db!.collection('paper_orders').countDocuments()).toBe(1);
    expect(await db!.collection('paper_positions').countDocuments({ status: 'open' })).toBe(1);
  });

  it('retries a real account-guard conflict and rejects exposure committed by the winner', async () => {
    // Removing the guard (or skipping the retry) must fail this test: the first
    // order is uncommitted when the second request reaches the guard.
    const fixtures = makeFixtures();
    const quoteBatch = await fixtures.marketData.getQuotes(['EUR/USD', 'GBP/USD', 'XAU/USD']);
    const calendarFeed = await fixtures.calendar.getCalendar({ limit: 500 });
    const program = `
      import { readSync, writeSync } from 'node:fs';
      import { MongoClient } from 'mongodb';
      import { createEnv } from '@atc/config';
      import { PaperTradingService } from './apps/api/src/paper-trading/service.ts';
      const fixture = JSON.parse(process.argv[1]);
      const client = new MongoClient(fixture.uri);
      await client.connect();
      const service = new PaperTradingService({
        db: client.db(fixture.name),
        env: createEnv({
          NODE_ENV: 'test', MONGODB_URI: fixture.uri, MONGODB_DB: fixture.name,
          SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
          AUTH_MODE: 'disabled', LIVE_TRADING_ENABLED: 'false',
          ENABLE_SCHEDULER: 'false', PAPER_RISK_PER_TRADE_PCT: '2',
        }),
        marketData: { getQuotes: async () => fixture.quoteBatch },
        calendar: { getCalendar: async () => fixture.calendarFeed },
        now: () => new Date(fixture.instant),
        logger: { info: () => {
          writeSync(1, 'ready\\n');
          const buffer = Buffer.alloc(1);
          if (readSync(0, buffer, 0, 1, null) !== 1) throw new Error('Barrier closed');
        } },
      });
      await service.createOrder(fixture.input);
      await client.close();
    `;
    const winner = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        program,
        JSON.stringify({
          uri,
          name,
          instant: instant.toISOString(),
          input: marketInput,
          quoteBatch,
          calendarFeed,
        }),
      ],
      {
        cwd: process.cwd(),
        env: { PATH: process.env.PATH, TSX_TSCONFIG_PATH: path.resolve('apps/api/tsconfig.json') },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    winner.stderr.setEncoding('utf8');
    winner.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        winner.once('close', (code, signal) => resolve({ code, signal }));
      },
    );
    const ready = new Promise<void>((resolve, reject) => {
      let output = '';
      winner.stdout.setEncoding('utf8');
      winner.stdout.on('data', (chunk: string) => {
        output += chunk;
        if (output.includes('ready\n')) resolve();
      });
      winner.once('error', reject);
      winner.once('close', (code, signal) =>
        reject(new Error(`Winner exited ${code}/${signal}: ${stderr}`)),
      );
    });
    const contender = new MongoClient(uri!, {
      monitorCommands: true,
      serverSelectionTimeoutMS: 5000,
    });
    const started = new Map<number, { session: string; transaction: string }>();
    const conflicts: Array<{ session: string; transaction: string }> = [];
    const successes: Array<{ session: string; transaction: string }> = [];
    let signalConflict!: () => void;
    const conflictObserved = new Promise<void>((resolve) => {
      signalConflict = resolve;
    });
    contender.on('commandStarted', (event) => {
      const command = event.command;
      if (
        event.databaseName === name &&
        event.commandName === 'update' &&
        command.update === 'settings' &&
        command.updates?.[0]?.q?.key === 'paper-account-serialization' &&
        command.autocommit === false
      ) {
        started.set(event.requestId, {
          session: command.lsid.id.toString('base64'),
          transaction: command.txnNumber.toString(),
        });
      }
    });
    contender.on('commandFailed', (event) => {
      const attempt = started.get(event.requestId);
      if (attempt && (event.failure as Error & { code?: number }).code === 112) {
        conflicts.push(attempt);
        signalConflict();
      }
    });
    contender.on('commandSucceeded', (event) => {
      const attempt = started.get(event.requestId);
      if (attempt) successes.push(attempt);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Contention barrier timed out')), 30_000);
    });
    let outcome:
      | Promise<PromiseSettledResult<Awaited<ReturnType<PaperTradingService['createOrder']>>>>
      | undefined;
    try {
      await Promise.race([ready, timeout]);
      // The winner's writes exist inside its transaction but are not visible yet.
      expect(await db!.collection('paper_orders').countDocuments()).toBe(0);
      expect(await db!.collection('paper_positions').countDocuments()).toBe(0);
      await contender.connect();
      const competingService = new PaperTradingService({
        db: contender.db(name),
        env: createEnv({
          NODE_ENV: 'test',
          MONGODB_URI: uri!,
          MONGODB_DB: name,
          SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
          AUTH_MODE: 'disabled',
          LIVE_TRADING_ENABLED: 'false',
          ENABLE_SCHEDULER: 'false',
          PAPER_RISK_PER_TRADE_PCT: '2',
        }),
        ...fixtures,
        now,
      });
      outcome = competingService
        .createOrder({ ...marketInput, idempotencyKey: 'market-conflict' })
        .then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (reason: unknown) => ({ status: 'rejected' as const, reason }),
        );
      await Promise.race([
        conflictObserved,
        outcome.then((result) => {
          throw new Error(`Contender settled before conflict: ${result.status}`);
        }),
        timeout,
      ]);
      winner.stdin.end('x');
      expect(await Promise.race([exited, timeout])).toEqual({ code: 0, signal: null });
      expect(await Promise.race([outcome, timeout])).toMatchObject({
        status: 'rejected',
        reason: { code: 'CORRELATION_LIMIT' },
      });
      expect(conflicts.length).toBeGreaterThan(0);
      expect(
        successes.some(
          (attempt) =>
            attempt.session === conflicts[0]!.session &&
            BigInt(attempt.transaction) > BigInt(conflicts[0]!.transaction),
        ),
      ).toBe(true);
      expect(await db!.collection('paper_orders').countDocuments()).toBe(1);
      const order = await db!
        .collection('paper_orders')
        .findOne({ idempotencyKey: marketInput.idempotencyKey });
      expect(order).toMatchObject({
        status: 'filled',
        lifecycleState: 'complete',
        riskDecision: { approved: true },
      });
      expect(
        await db!.collection('paper_orders').countDocuments({ idempotencyKey: 'market-conflict' }),
      ).toBe(0);
      expect(await db!.collection('paper_positions').countDocuments({ status: 'open' })).toBe(1);
      expect(
        await db!.collection('paper_positions').findOne({ orderId: order!.orderId }),
      ).toMatchObject({
        positionId: order!.positionId,
        status: 'open',
      });
      expect(await db!.collection('paper_trades').countDocuments()).toBe(0);
      expect(await service.getAccountState()).toMatchObject({
        balance: 9999.37,
        equity: 9998.29,
        openEntryCosts: 0.63,
        unrealizedPnL: -1.08,
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (winner.exitCode === null && winner.signalCode === null) {
        // Release the transaction even on assertion failure before resorting to a kill.
        if (!winner.stdin.destroyed && !winner.stdin.writableEnded) winner.stdin.end('x');
        let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          exited,
          new Promise<void>((resolve) => {
            cleanupTimer = setTimeout(resolve, 5000);
          }),
        ]);
        if (cleanupTimer) clearTimeout(cleanupTimer);
        if (winner.exitCode === null && winner.signalCode === null) winner.kill('SIGKILL');
      }
      await exited;
      await contender.close();
      if (outcome) await outcome;
    }
  }, 45_000);

  it('keeps an unreached limit pending, fills once concurrently, and retries after restart', async () => {
    const pending = await service.createOrder({
      ...marketInput,
      idempotencyKey: 'limit-0001',
      type: 'limit',
      limitPrice: 1.049,
    });
    const orderId = pending.order.orderId as string;
    await expect(service.fillOrder(orderId)).rejects.toMatchObject({ code: 'LIMIT_NOT_REACHED' });
    expect(await db!.collection('paper_orders').findOne({ orderId })).toMatchObject({
      status: 'pending',
      lifecycleState: 'pending',
    });
    expect(await db!.collection('paper_positions').countDocuments({ orderId })).toBe(0);
    bid = 1.048;
    const fills = await Promise.all([service.fillOrder(orderId), service.fillOrder(orderId)]);
    expect(fills.map((result) => result.duplicate).sort()).toEqual([false, true]);
    expect(fills[0]!.position.positionId).toBe(fills[1]!.position.positionId);
    expect(await db!.collection('paper_positions').countDocuments({ orderId })).toBe(1);
    expect(await db!.collection('paper_orders').findOne({ orderId })).toMatchObject({
      status: 'filled',
      lifecycleState: 'complete',
    });
    expect((await makeService().fillOrder(orderId)).duplicate).toBe(true);
  });

  it('rolls back a failed position insert and succeeds on retry without bypassing the gate', async () => {
    await db!.command({
      collMod: 'paper_positions',
      validator: { $jsonSchema: { required: ['injectedFailure'] } },
    });
    await expect(service.createOrder(marketInput)).rejects.toMatchObject({ code: 121 });
    expect(await db!.collection('paper_orders').countDocuments()).toBe(0);
    expect(await db!.collection('paper_positions').countDocuments()).toBe(0);
    expect((await service.getAccountState()).balance).toBe(10000);
    await db!.command({ collMod: 'paper_positions', validator: {} });
    await service.setKillSwitch(true, 'fixture');
    await expect(makeService().createOrder(marketInput)).rejects.toMatchObject({
      code: 'KILL_SWITCH',
    });
    expect(await db!.collection('paper_orders').countDocuments()).toBe(0);
    await service.setKillSwitch(false);
    const created = await makeService().createOrder(marketInput);
    expect(created.duplicate).toBe(false);
    expect(
      await db!.collection('paper_positions').countDocuments({ orderId: created.order.orderId }),
    ).toBe(1);
  });

  it('rolls back a limit fill when the position write fails and resumes from pending', async () => {
    const pending = await service.createOrder({
      ...marketInput,
      idempotencyKey: 'limit-failure',
      type: 'limit',
      limitPrice: 1.0505,
    });
    const orderId = pending.order.orderId as string;
    await db!.command({
      collMod: 'paper_positions',
      validator: { $jsonSchema: { required: ['injectedFailure'] } },
    });
    await expect(service.fillOrder(orderId)).rejects.toMatchObject({ code: 121 });
    expect(await db!.collection('paper_orders').findOne({ orderId })).toMatchObject({
      status: 'pending',
      lifecycleState: 'pending',
      positionId: null,
    });
    expect(await db!.collection('paper_positions').countDocuments({ orderId })).toBe(0);
    expect((await service.getAccountState()).openOrders).toHaveLength(1);
    await db!.command({ collMod: 'paper_positions', validator: {} });
    const filled = await makeService().fillOrder(orderId);
    expect(filled.duplicate).toBe(false);
    expect(await db!.collection('paper_positions').countDocuments({ orderId })).toBe(1);
  });

  it('rolls back a failed trade write and recovers the same close on retry', async () => {
    const created = await service.createOrder(marketInput);
    const orderId = created.order.orderId;
    const positionId = created.position!.positionId as string;
    const before = await service.getAccountState();
    await db!.command({
      collMod: 'paper_trades',
      validator: { $jsonSchema: { required: ['injectedFailure'] } },
    });
    bid = 1.06;
    await expect(service.closePosition(positionId, { reason: 'manual' })).rejects.toMatchObject({
      code: 121,
    });
    expect(await db!.collection('paper_orders').findOne({ orderId })).toMatchObject({
      status: 'filled',
      lifecycleState: 'complete',
    });
    expect(await db!.collection('paper_positions').findOne({ positionId })).toMatchObject({
      status: 'open',
    });
    expect(await db!.collection('paper_trades').countDocuments()).toBe(0);
    expect(await service.getAccountState()).toEqual(before);
    await db!.command({ collMod: 'paper_trades', validator: {} });
    const closed = await makeService().closePosition(positionId, { reason: 'manual' });
    const retry = await makeService().closePosition(positionId, { reason: 'manual' });
    expect(retry!.trade.tradeId).toBe(closed!.trade.tradeId);
    expect(await db!.collection('paper_trades').countDocuments({ positionId })).toBe(1);
    expect((await service.getAccountState()).balance).toBe(10087.48);
  });

  it('recovers after the application process is killed before a market order commits', async () => {
    // A non-transactional create would expose the order and position at the barrier.
    // The logger runs after both writes but before the transaction callback returns.
    await db!.collection('paper_trades').insertOne({
      tradeId: 'prior-trade',
      positionId: 'prior-position',
      realizedPnL: 12.34,
      costs: 4.5,
      closedAt: '2026-11-30T10:00:00.000Z',
      accountingVersion: 1,
    });
    await service.setKillSwitch(false, 'preserve');
    const before = await service.getAccountState();
    const fixtures = makeFixtures();
    const quoteBatch = await fixtures.marketData.getQuotes(['EUR/USD', 'GBP/USD', 'XAU/USD']);
    const calendarFeed = await fixtures.calendar.getCalendar({ limit: 500 });
    const input = { ...marketInput, idempotencyKey: 'process-recovery-0001' };

    // Separate OS processes execute the real service; only external quote/calendar data
    // and a synchronous pre-commit barrier are test fixtures.
    const childProgram = `
      import { writeSync } from 'node:fs';
      import { MongoClient } from 'mongodb';
      import { createEnv } from '@atc/config';
      import { PaperTradingService } from './apps/api/src/paper-trading/service.ts';
      const fixture = JSON.parse(process.argv[1]);
      const client = new MongoClient(fixture.uri, {
        serverSelectionTimeoutMS: 5000, monitorCommands: true, appName: fixture.appName,
      });
      const pending = new Map();
      const acknowledged = [];
      client.on('commandStarted', event => {
        if (event.commandName === 'insert' &&
            ['paper_orders', 'paper_positions'].includes(event.command.insert)) {
          pending.set(event.requestId, {
            collection: event.command.insert, autocommit: event.command.autocommit,
            transaction: event.command.txnNumber?.toString(),
          });
        }
      });
      client.on('commandSucceeded', event => {
        const write = pending.get(event.requestId);
        if (write) acknowledged.push(write);
      });
      await client.connect();
      const service = new PaperTradingService({
        db: client.db(fixture.name),
        env: createEnv({
          NODE_ENV: 'test', MONGODB_URI: fixture.uri, MONGODB_DB: fixture.name,
          SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
          AUTH_MODE: 'disabled', LIVE_TRADING_ENABLED: 'false',
          ENABLE_SCHEDULER: 'false', PAPER_RISK_PER_TRADE_PCT: '2',
        }),
        marketData: { getQuotes: async () => fixture.quoteBatch },
        calendar: { getCalendar: async () => fixture.calendarFeed },
        now: () => new Date(fixture.instant),
        logger: fixture.pause ? {
          info: () => {
            writeSync(1, JSON.stringify({ phase: 'before-commit', acknowledged }) + '\\n');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
          },
        } : undefined,
      });
      const result = await service.createOrder(fixture.input);
      await client.close();
      writeSync(1, JSON.stringify({ phase: 'complete', result }) + '\\n');
    `;

    function startChild(pause: boolean) {
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          childProgram,
          JSON.stringify({
            uri,
            name,
            instant: instant.toISOString(),
            input,
            quoteBatch,
            calendarFeed,
            pause,
            appName: `task014-recovery-${token}`,
          }),
        ],
        {
          cwd: process.cwd(),
          env: {
            PATH: process.env.PATH,
            TSX_TSCONFIG_PATH: path.resolve('apps/api/tsconfig.json'),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolve) => {
          child.once('close', (code, signal) => resolve({ code, signal }));
        },
      );
      const message = new Promise<Record<string, unknown>>((resolve, reject) => {
        let output = '';
        // A killed client's open transaction may retain locks until Mongo's
        // transaction-lifetime reaper runs (60 seconds by default).
        const timer = setTimeout(() => reject(new Error(`Child timed out: ${stderr}`)), 120_000);
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          output += chunk;
          const end = output.indexOf('\n');
          if (end < 0) return;
          clearTimeout(timer);
          try {
            resolve(JSON.parse(output.slice(0, end)));
          } catch (error) {
            reject(error);
          }
        });
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once('close', (code, signal) => {
          clearTimeout(timer);
          reject(new Error(`Child exited before reporting: ${code}/${signal}: ${stderr}`));
        });
      });
      return { child, exited, message };
    }

    const interrupted = startChild(true);
    try {
      const barrier = await interrupted.message;
      expect(barrier).toMatchObject({
        phase: 'before-commit',
        acknowledged: [
          { collection: 'paper_orders', autocommit: false },
          { collection: 'paper_positions', autocommit: false },
        ],
      });
      const writes = barrier.acknowledged as Array<{ transaction: string }>;
      expect(writes[0]!.transaction).toBeTruthy();
      expect(writes[0]!.transaction).toBe(writes[1]!.transaction);
      const activeTransactions = await client
        .db('admin')
        .aggregate([
          { $currentOp: { allUsers: true, idleSessions: true } },
          { $match: { appName: `task014-recovery-${token}`, transaction: { $exists: true } } },
        ])
        .toArray();
      expect(activeTransactions).toHaveLength(1);
      expect(
        await db!
          .collection('paper_orders')
          .countDocuments({ idempotencyKey: input.idempotencyKey }),
      ).toBe(0);
      expect(await db!.collection('paper_positions').countDocuments({ status: 'open' })).toBe(0);
      expect(await service.getAccountState()).toEqual(before);
      expect(interrupted.child.kill('SIGKILL')).toBe(true);
      expect(await interrupted.exited).toEqual({ code: null, signal: 'SIGKILL' });
    } finally {
      if (interrupted.child.exitCode === null && interrupted.child.signalCode === null) {
        interrupted.child.kill('SIGKILL');
      }
      await interrupted.exited;
    }

    expect(
      await db!.collection('paper_orders').countDocuments({ idempotencyKey: input.idempotencyKey }),
    ).toBe(0);
    expect(await db!.collection('paper_positions').countDocuments({ status: 'open' })).toBe(0);
    const restarted = startChild(false);
    try {
      const completed = await restarted.message;
      expect(completed).toMatchObject({ phase: 'complete', result: { duplicate: false } });
      expect(await restarted.exited).toEqual({ code: 0, signal: null });
      const order = await db!
        .collection('paper_orders')
        .findOne({ idempotencyKey: input.idempotencyKey });
      expect(order).toMatchObject({ status: 'filled', lifecycleState: 'complete' });
      expect(
        await db!
          .collection('paper_positions')
          .countDocuments({ orderId: order!.orderId, status: 'open' }),
      ).toBe(1);
      expect(
        await db!.collection('paper_trades').findOne({ tradeId: 'prior-trade' }),
      ).toMatchObject({
        realizedPnL: 12.34,
        costs: 4.5,
      });
      expect(await service.getKillSwitch()).toMatchObject({ enabled: false, reason: 'preserve' });
      expect(await service.getAccountState()).toMatchObject({
        balance: 10011.71,
        realizedPnL: 12.34,
        openEntryCosts: 0.63,
        unrealizedPnL: -1.08,
      });
      const retry = await makeService().createOrder(input);
      expect(retry.duplicate).toBe(true);
      expect(retry.order.orderId).toBe(order!.orderId);
      expect(
        await db!
          .collection('paper_orders')
          .countDocuments({ idempotencyKey: input.idempotencyKey }),
      ).toBe(1);
    } finally {
      if (restarted.child.exitCode === null && restarted.child.signalCode === null) {
        restarted.child.kill('SIGKILL');
      }
      await restarted.exited;
    }
  }, 180_000);

  it('migrates historical account data without altering financial values or the kill switch', async () => {
    await db!
      .collection<{ _id: string }>('schema_migrations')
      .deleteOne({ _id: 'paper-lifecycle-and-accounting-v2' });
    await db!.collection('paper_trades').insertOne({
      tradeId: 'legacy',
      positionId: 'legacy-position',
      realizedPnL: 12.34,
      costs: 4.5,
      closedAt: '2026-11-30T10:00:00.000Z',
    });
    await service.setKillSwitch(true, 'preserve');
    await migratePaperLifecycle(db!);
    await migratePaperLifecycle(db!);
    expect(await db!.collection('paper_trades').findOne({ tradeId: 'legacy' })).toMatchObject({
      realizedPnL: 12.34,
      costs: 4.5,
      accountingVersion: 1,
      legacyRecord: true,
    });
    expect(await service.getAccountState()).toMatchObject({
      startingBalance: 10000,
      balance: 10012.34,
      realizedPnL: 12.34,
      dailyPnL: 12.34,
    });
    expect(await service.getKillSwitch()).toMatchObject({ enabled: true, reason: 'preserve' });
    await expect(makeService().createOrder(marketInput)).rejects.toMatchObject({
      code: 'KILL_SWITCH',
    });
    expect(await db!.collection('paper_trades').countDocuments()).toBe(1);
    expect(await db!.collection('paper_orders').countDocuments()).toBe(0);
  });
});
