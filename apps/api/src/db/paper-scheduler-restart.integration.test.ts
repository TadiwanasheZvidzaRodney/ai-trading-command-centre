import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createEnv } from '@atc/config';
import type { CalendarService } from '@atc/economic-calendar';
import type { MarketDataService } from '@atc/market-data';
import { MongoClient } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { PaperTradingService } from '../paper-trading/service.js';
import { ensureIndexes } from './indexes.js';
import { migratePaperLifecycle } from './paper-migrations.js';

// MONGODB_SCHEDULER_RESTART_TEST=1 npm test -- apps/api/src/db/paper-scheduler-restart.integration.test.ts
const run = process.env.MONGODB_SCHEDULER_RESTART_TEST === '1' ? describe : describe.skip;

run('paper scheduler across API process interruption', () => {
  it('recovers from interrupted quote evaluation and an acknowledged uncommitted scheduler close', async () => {
    // Missing scheduler startup, applying an interrupted quote, replaying downtime,
    // mis-accounting recovery, or closing twice must fail.
    const token = randomUUID();
    const name = `atc-paper-scheduler-${token}`;
    const label = 'atc.paper-scheduler-owner';
    const dbName = `paper_scheduler_${token.replaceAll('-', '')}`;
    const docker = (...args: string[]) =>
      execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    const children = new Set<ChildProcess>();
    let client: MongoClient | undefined;
    let created = false;
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const waitFor = async (condition: () => Promise<boolean>, description: string, ms = 25_000) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (await condition()) return;
        await sleep(200);
      }
      throw new Error(`Timed out waiting for ${description}`);
    };
    const stopChild = async (child: ChildProcess) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
      if (!child.kill('SIGKILL')) throw new Error('Could not kill owned API child');
      await exited;
    };
    const cleanupContainer = () => {
      let owner: string | undefined;
      try {
        owner = docker('inspect', '--format', `{{index .Config.Labels "${label}"}}`, name);
      } catch {
        if (created) throw new Error('Could not verify container ownership for cleanup');
      }
      if (owner === token) docker('rm', '-f', '-v', name);
      else if (owner !== undefined) throw new Error('Refusing to remove an unowned container');
    };
    try {
      const id = docker(
        'create',
        '--pull=never',
        '--name',
        name,
        '--label',
        `${label}=${token}`,
        '-p',
        '127.0.0.1::27017',
        'mongo:8.0',
        '--replSet',
        'paperschedulerrs',
        '--bind_ip_all',
        '--setParameter',
        'transactionLifetimeLimitSeconds=30',
      );
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Unexpected container ID');
      created = true;
      docker('start', id);
      const waitMongo = (script: string) => {
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          try {
            docker('exec', id, 'mongosh', '--quiet', '--eval', script);
            return;
          } catch {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
          }
        }
        throw new Error('Disposable MongoDB did not become ready');
      };
      waitMongo('if (!db.adminCommand({ping: 1}).ok) quit(1)');
      docker(
        'exec',
        id,
        'mongosh',
        '--quiet',
        '--eval',
        'rs.initiate({_id:"paperschedulerrs",members:[{_id:0,host:"127.0.0.1:27017"}]})',
      );
      waitMongo('if (!db.adminCommand({hello: 1}).isWritablePrimary) quit(1)');
      const published = docker('port', id, '27017/tcp');
      if (!/^127\.0\.0\.1:\d+$/.test(published)) throw new Error('Unexpected Mongo port');
      const port = Number(published.split(':')[1]);
      if (port === 27017) throw new Error('Refusing default Mongo port');
      const uri = `mongodb://127.0.0.1:${port}/?directConnection=true&replicaSet=paperschedulerrs`;
      client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
      await client.connect();
      const db = client.db(dbName);
      await migratePaperLifecycle(db);
      await ensureIndexes(db);
      await db.collection('test_quote').insertOne({ fixture: 'current', bid: 1.05 });
      const instant = new Date('2026-11-30T12:00:00.000Z');
      const marketData = {
        getQuotes: async (symbols: readonly string[]) => ({
          fetchedAt: instant.toISOString(),
          errors: [],
          quotes: symbols.map((instrument) => ({
            instrument,
            bid: 1.05,
            ask: 1.0501,
            mid: 1.05005,
            spread: 0.0001,
            provider: { id: 'fixture', displayName: 'Fixture', quality: 'reference' },
            observedAt: instant.toISOString(),
            fetchedAt: instant.toISOString(),
            ageSeconds: 0,
            stale: false,
            quality: 'reference',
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
              title: 'Synthetic event',
              currency: 'USD',
              country: 'USD',
              impact: 'low',
              scheduledAt: '2026-12-01T12:00:00.000Z',
              forecast: null,
              previous: null,
              actual: null,
              source: 'fixture',
              fetchedAt: instant.toISOString(),
              instruments: [],
            },
          ],
          weekStart: '2026-11-29T00:00:00.000Z',
          weekEnd: '2026-12-06T00:00:00.000Z',
          fetchedAt: instant.toISOString(),
          cached: false,
          skippedCount: 0,
          error: null,
          notes: [],
        }),
      } as unknown as CalendarService;
      const service = new PaperTradingService({
        db,
        marketData,
        calendar,
        now: () => instant,
        env: createEnv({
          NODE_ENV: 'test',
          MONGODB_URI: uri,
          MONGODB_DB: dbName,
          SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
          AUTH_MODE: 'disabled',
          LIVE_TRADING_ENABLED: 'false',
          ENABLE_SCHEDULER: 'false',
          PAPER_RISK_PER_TRADE_PCT: '2',
        }),
      });
      const createdOrder = await service.createOrder({
        idempotencyKey: 'scheduler-process-0001',
        instrument: 'EUR/USD',
        side: 'buy',
        type: 'market',
        entryPrice: 1.05,
        stopPrice: 1.04,
        targetPrice: 1.08,
        quantity: 9000,
      });
      const positionId = String(createdOrder.position!.positionId);
      const orderId = createdOrder.order.orderId;
      await service.setKillSwitch(false, 'test-preserve');

      const startChild = async (closeBarrier = false) => {
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', 'apps/api/src/db/test-utils/paper-scheduler-process.ts'],
          {
            cwd: process.cwd(),
            env: {
              PATH: process.env.PATH,
              TSX_TSCONFIG_PATH: path.resolve('apps/api/tsconfig.json'),
              TEST_MONGO_URI: uri,
              TEST_DB_NAME: dbName,
              TEST_DISABLE_SCHEDULER: process.env.TEST_DISABLE_SCHEDULER,
              TEST_CLOSE_BARRIER: closeBarrier ? '1' : '0',
              TEST_APP_NAME: `atc-scheduler-${token}`,
            },
            stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
          },
        );
        children.add(child);
        const address = await new Promise<string>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('API child readiness timed out')),
            30_000,
          );
          child.once('message', (message: { ready: boolean; address?: string }) => {
            clearTimeout(timer);
            if (message.ready && message.address) resolve(message.address);
            else reject(new Error('API child startup failed'));
          });
          child.once('error', () => {
            clearTimeout(timer);
            reject(new Error('API child spawn failed'));
          });
          child.once('exit', () => {
            clearTimeout(timer);
            reject(new Error('API child exited early'));
          });
        });
        if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(address)) throw new Error('Unexpected API address');
        return { child, address };
      };
      const setBid = async (bid: number) => {
        await db.collection('test_quote').updateOne({ fixture: 'current' }, { $set: { bid } });
      };
      const first = await startChild();
      await setBid(1.055);
      await waitFor(
        async () =>
          (await db.collection('paper_positions').findOne({ positionId }))?.currentPrice === 1.055,
        'first scheduler mark',
      );
      expect(await service.getAccountState()).toMatchObject({
        balance: 9999.37,
        equity: 10043.29,
        realizedPnL: 0,
        unrealizedPnL: 43.92,
        openEntryCosts: 0.63,
      });

      // Only the scheduler requests quotes in this child at this point. It has read
      // the open position and is blocked awaiting this target-crossing quote.
      const barrier = new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          first.child.off('message', onMessage);
          reject(new Error('Timed out waiting for in-flight evaluation barrier'));
        }, 25_000);
        const onMessage = (message: unknown) => {
          if (
            typeof message !== 'object' ||
            message === null ||
            !('phase' in message) ||
            message.phase !== 'quote-barrier'
          )
            return;
          clearTimeout(timer);
          first.child.off('message', onMessage);
          resolve(message);
        };
        first.child.on('message', onMessage);
      });
      await db
        .collection('test_quote')
        .updateOne({ fixture: 'current' }, { $set: { bid: 1.08, pause: true } });
      expect(await barrier).toMatchObject({
        phase: 'quote-barrier',
        instruments: ['EUR/USD'],
        bid: 1.08,
      });
      expect(first.child.exitCode).toBeNull();
      expect(first.child.signalCode).toBeNull();
      expect(await db.collection('paper_positions').findOne({ positionId })).toMatchObject({
        status: 'open',
        currentPrice: 1.055,
        unrealizedPnL: 43.92,
      });
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(0);
      const firstExit = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
        first.child.once('exit', (code, signal) => resolve({ code, signal })),
      );
      await stopChild(first.child);
      expect(await firstExit).toEqual({ code: null, signal: 'SIGKILL' });

      // The target exists only while no API process is running, for longer than one interval.
      await db
        .collection('test_quote')
        .updateOne({ fixture: 'current' }, { $set: { bid: 1.09, pause: false } });
      await sleep(11_000);
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(0);
      expect(await service.getAccountState()).toMatchObject({
        balance: 9999.37,
        equity: 10043.29,
        realizedPnL: 0,
        unrealizedPnL: 43.92,
        openEntryCosts: 0.63,
      });
      expect(await db.collection('paper_positions').findOne({ positionId })).toMatchObject({
        status: 'open',
        currentPrice: 1.055,
      });
      await setBid(1.06);
      const restarted = await startChild(true);
      await waitFor(
        async () =>
          (await db.collection('paper_positions').findOne({ positionId }))?.currentPrice === 1.06,
        'restarted scheduler mark',
      );
      expect(await db.collection('paper_positions').findOne({ positionId })).toMatchObject({
        status: 'open',
        currentPrice: 1.06,
      });
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(0);
      expect(await service.getAccountState()).toMatchObject({
        balance: 9999.37,
        equity: 10088.29,
        realizedPnL: 0,
        unrealizedPnL: 88.92,
        openEntryCosts: 0.63,
      });
      expect(await service.getKillSwitch()).toMatchObject({
        enabled: false,
        reason: 'test-preserve',
      });
      const response = await fetch(`${restarted.address}/api/v1/paper-orders`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        data: { orders: Array<{ orderId: string; status: string }> };
      };
      expect(body.data.orders).toEqual(
        expect.arrayContaining([expect.objectContaining({ orderId, status: 'filled' })]),
      );

      await service.setKillSwitch(true, 'test-halt');
      // The scheduler, not an API call, initiates this close. The child fixture
      // must block synchronously in Mongo commandSucceeded after all three writes.
      const stream = restarted.child.stdout;
      if (!stream) throw new Error('Missing close barrier pipe');
      const closeBarrier = new Promise<Record<string, unknown>>((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => {
          stream.off('data', onData);
          reject(new Error('Timed out waiting for acknowledged close writes'));
        }, 25_000);
        const onData = (chunk: Buffer) => {
          output += chunk.toString('utf8');
          const end = output.indexOf('\n');
          if (end < 0) return;
          clearTimeout(timer);
          stream.off('data', onData);
          try {
            resolve(JSON.parse(output.slice(0, end)) as Record<string, unknown>);
          } catch {
            reject(new Error('Invalid close barrier message'));
          }
        };
        stream.on('data', onData);
      });
      await setBid(1.08);
      const evidence = await closeBarrier;
      expect(evidence).toMatchObject({
        phase: 'close-writes-acknowledged',
        writes: [
          {
            collection: 'paper_positions',
            command: 'findAndModify',
            acknowledged: 1,
            closedValue: true,
          },
          { collection: 'paper_orders', command: 'update', acknowledged: 1, modified: 1 },
          { collection: 'paper_trades', command: 'update', acknowledged: 1, upserted: true },
        ],
        sameSession: true,
        sameTransaction: true,
        autocommit: false,
        commitsStarted: 0,
      });
      expect(typeof evidence.session).toBe('string');
      expect(typeof evidence.transaction).toBe('string');
      const activeTransactions = async () =>
        client!
          .db('admin')
          .aggregate([
            { $currentOp: { allUsers: true, idleSessions: true } },
            { $match: { appName: `atc-scheduler-${token}`, transaction: { $exists: true } } },
          ])
          .toArray();
      const active = await activeTransactions();
      expect(active).toHaveLength(1);
      expect(JSON.stringify(Buffer.from(active[0]!.lsid.id.buffer).toString('base64'))).toBe(
        evidence.session,
      );
      expect(active[0]!.transaction.parameters.txnNumber.toString()).toBe(evidence.transaction);
      expect(restarted.child.exitCode).toBeNull();
      expect(restarted.child.signalCode).toBeNull();
      expect(await db.collection('paper_positions').findOne({ positionId })).toMatchObject({
        status: 'open',
        currentPrice: 1.08,
      });
      expect(await db.collection('paper_orders').findOne({ orderId })).toMatchObject({
        status: 'filled',
      });
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(0);
      const secondExit = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
        restarted.child.once('exit', (code, signal) => resolve({ code, signal })),
      );
      await stopChild(restarted.child);
      expect(await secondExit).toEqual({ code: null, signal: 'SIGKILL' });
      const afterKill = await activeTransactions();
      expect(afterKill).toHaveLength(1);
      expect(JSON.stringify(Buffer.from(afterKill[0]!.lsid.id.buffer).toString('base64'))).toBe(
        evidence.session,
      );
      expect(afterKill[0]!.transaction.parameters.txnNumber.toString()).toBe(evidence.transaction);
      await db
        .collection('test_quote')
        .updateOne({ fixture: 'current' }, { $set: { bid: 1.09, pause: false } });
      await sleep(11_000);
      await waitFor(
        async () => (await activeTransactions()).length === 0,
        'aborted transaction cleanup',
        75_000,
      );
      expect(await db.collection('paper_positions').findOne({ positionId })).toMatchObject({
        status: 'open',
        currentPrice: 1.08,
      });
      expect(await db.collection('paper_orders').findOne({ orderId })).toMatchObject({
        status: 'filled',
      });
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(0);
      expect(await service.getAccountState()).toMatchObject({
        balance: 9999.37,
        equity: 10268.29,
        realizedPnL: 0,
        unrealizedPnL: 268.92,
        openEntryCosts: 0.63,
      });
      expect(await service.getKillSwitch()).toMatchObject({
        enabled: true,
        reason: 'test-halt',
      });
      await setBid(1.06);
      const recovered = await startChild();
      await waitFor(
        async () =>
          (await db.collection('paper_positions').findOne({ positionId }))?.currentPrice === 1.06,
        'post-transaction-restart mark',
      );
      expect(await db.collection('paper_positions').findOne({ positionId })).toMatchObject({
        status: 'open',
        currentPrice: 1.06,
      });
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(0);
      expect(await db.collection('paper_orders').findOne({ orderId })).toMatchObject({
        status: 'filled',
      });
      expect(await service.getAccountState()).toMatchObject({
        balance: 9999.37,
        equity: 10088.29,
        realizedPnL: 0,
        unrealizedPnL: 88.92,
        openEntryCosts: 0.63,
      });
      const switchResponse = await fetch(`${recovered.address}/api/v1/risk/kill-switch`);
      expect(switchResponse.status).toBe(200);
      expect(await switchResponse.json()).toMatchObject({
        data: { enabled: true, reason: 'test-halt' },
      });
      await setBid(1.08);
      await waitFor(
        async () => (await db.collection('paper_trades').countDocuments({ positionId })) === 1,
        'target close',
      );
      expect(await db.collection('paper_trades').findOne({ positionId })).toMatchObject({
        closeReason: 'target',
        exitQuote: { bid: 1.08, ask: 1.0801 },
        entryPrice: 1.05012,
        exitPrice: 1.07998,
        grossPnL: 268.74,
        costs: 1.26,
        realizedPnL: 267.48,
      });
      expect(await db.collection('paper_positions').findOne({ positionId })).toMatchObject({
        status: 'closed',
      });
      expect(await db.collection('paper_orders').findOne({ orderId })).toMatchObject({
        status: 'closed',
      });
      await sleep(11_000);
      expect(await db.collection('paper_trades').countDocuments({ positionId })).toBe(1);
      expect(await db.collection('paper_positions').countDocuments({ positionId })).toBe(1);
      expect(await db.collection('paper_orders').countDocuments({ orderId })).toBe(1);
      expect(await service.getAccountState()).toMatchObject({
        balance: 10267.48,
        equity: 10267.48,
        realizedPnL: 267.48,
        unrealizedPnL: 0,
        openEntryCosts: 0,
        openPositions: [],
        openOrders: [],
      });
      expect(await service.getKillSwitch()).toMatchObject({ enabled: true, reason: 'test-halt' });
      await expect(
        service.createOrder({
          idempotencyKey: 'scheduler-halted-order',
          instrument: 'EUR/USD',
          side: 'buy',
          type: 'market',
          entryPrice: 1.05,
          stopPrice: 1.04,
          targetPrice: 1.08,
          quantity: 9000,
        }),
      ).rejects.toMatchObject({ code: 'KILL_SWITCH' });
      expect(await db.collection('paper_orders').countDocuments()).toBe(1);
    } finally {
      try {
        for (const child of children) await stopChild(child);
      } finally {
        try {
          await client?.close();
        } finally {
          cleanupContainer();
        }
      }
    }
  }, 300_000);
});
