import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createEnv } from '@atc/config';
import type { CalendarService } from '@atc/economic-calendar';
import type { MarketDataService } from '@atc/market-data';
import { MongoClient, MongoError } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { PaperTradingService } from '../paper-trading/service.js';
import { ensureIndexes } from './indexes.js';
import { migratePaperLifecycle } from './paper-migrations.js';

// Explicit opt-in: creates an isolated container on the local Docker socket.
// Run with MONGODB_SERVER_RESTART_TEST=1 npm test -- apps/api/src/db/paper-server-restart.integration.test.ts
const run = process.env.MONGODB_SERVER_RESTART_TEST === '1' ? describe : describe.skip;

run('paper recovery after a disposable MongoDB server crash', () => {
  it('retries an interrupted create without losing committed history or bypassing the kill switch', async () => {
    // A non-transactional create would leave a partial/duplicate position after the crash.
    const token = randomUUID();
    let container = `atc-paper-restart-${token}`;
    const label = 'atc.paper-restart-owner';
    const docker = (...args: string[]) =>
      execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    let client: MongoClient | undefined;
    let crashed = false;
    let created = false;
    const cleanup = () => {
      let owner: string | undefined;
      try {
        owner = docker('inspect', '--format', `{{index .Config.Labels "${label}"}}`, container);
      } catch (error) {
        if (created) throw error;
        // Creation may have failed before the container existed.
      }
      if (owner === token) docker('rm', '-f', '-v', container);
      else if (owner !== undefined) throw new Error('Refusing to remove an unowned container');
    };
    try {
      // Docker may assign a different automatic port on restart. Reserve an
      // ephemeral port first, then request that exact port for both starts.
      // A competing bind between release and create causes a safe setup failure.
      const port = await new Promise<number>((resolve, reject) => {
        const server = createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          const address = server.address();
          if (!address || typeof address === 'string') {
            server.close();
            reject(new Error('Could not reserve a loopback port'));
            return;
          }
          server.close((error) => (error ? reject(error) : resolve(address.port)));
        });
      });
      if (port === 27017) throw new Error('Refusing the default MongoDB port');
      // No host mounts; image volumes belong to this container.
      const containerId = docker(
        'create',
        '--pull=never',
        '--name',
        container,
        '--label',
        `${label}=${token}`,
        '--network',
        'bridge',
        '-p',
        `127.0.0.1:${port}:27017`,
        'mongo:8.0',
        '--replSet',
        'task014rs',
        '--bind_ip_all',
      );
      if (!/^[a-f0-9]{64}$/.test(containerId)) throw new Error('Unexpected container ID');
      container = containerId;
      created = true;
      docker('start', container);

      const waitForMongo = (script: string) => {
        const deadline = Date.now() + 60_000;
        let lastError: unknown;
        while (Date.now() < deadline) {
          try {
            docker('exec', container, 'mongosh', '--quiet', '--eval', script);
            return;
          } catch (error) {
            lastError = error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
          }
        }
        throw new Error(`Disposable MongoDB did not become ready: ${String(lastError)}`);
      };
      waitForMongo('if (!db.adminCommand({ping: 1}).ok) quit(1)');
      docker(
        'exec',
        container,
        'mongosh',
        '--quiet',
        '--eval',
        'rs.initiate({_id:"task014rs",members:[{_id:0,host:"127.0.0.1:27017"}]})',
      );
      const waitForPrimary = () =>
        waitForMongo('if (!db.adminCommand({hello: 1}).isWritablePrimary) quit(1)');
      waitForPrimary();
      const published = docker('port', container, '27017/tcp');
      expect(published).toBe(`127.0.0.1:${port}`);
      const uri = `mongodb://127.0.0.1:${port}/?directConnection=true&replicaSet=task014rs`;
      client = new MongoClient(uri, { serverSelectionTimeoutMS: 30_000, monitorCommands: true });
      await client.connect();
      const db = client.db('paper_restart_test');
      await migratePaperLifecycle(db);
      await ensureIndexes(db);

      const instant = new Date('2026-11-30T12:00:00.000Z');
      let bid = 1.05;
      const marketData = {
        getQuotes: async (symbols: readonly string[]) => ({
          fetchedAt: instant.toISOString(),
          errors: [],
          quotes: symbols.map((instrument) => ({
            instrument,
            bid,
            ask: bid + 0.0001,
            mid: bid + 0.00005,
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
              title: 'Low-impact USD release',
              currency: 'USD',
              country: 'USD',
              impact: 'low',
              scheduledAt: '2026-12-01T12:00:00.000Z',
              forecast: null,
              previous: null,
              actual: null,
              source: 'forexfactory',
              fetchedAt: instant.toISOString(),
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
          fetchedAt: instant.toISOString(),
          cached: false,
          skippedCount: 0,
          error: null,
          notes: [],
        }),
      } as unknown as CalendarService;
      const env = createEnv({
        NODE_ENV: 'test',
        MONGODB_URI: uri,
        MONGODB_DB: db.databaseName,
        SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
        AUTH_MODE: 'disabled',
        LIVE_TRADING_ENABLED: 'false',
        ENABLE_SCHEDULER: 'false',
        PAPER_RISK_PER_TRADE_PCT: '2',
      });
      const base = { db, env, marketData, calendar, now: () => instant };
      const service = new PaperTradingService(base);
      const input = {
        idempotencyKey: 'prior-order',
        instrument: 'EUR/USD' as const,
        side: 'buy' as const,
        type: 'market' as const,
        entryPrice: 1.05,
        stopPrice: 1.04,
        targetPrice: 1.08,
        quantity: 9000,
      };
      const prior = await service.createOrder(input);
      bid = 1.06;
      const priorClose = await service.closePosition(prior.position!.positionId as string, {
        reason: 'manual',
      });
      if (!priorClose) throw new Error('Prior position could not be closed');
      await service.setKillSwitch(false, 'preserve');
      bid = 1.05;
      const before = await service.getAccountState();

      const pending = new Map<
        number,
        { collection: string; transaction: string; autocommit: boolean }
      >();
      const acknowledged: Array<{ collection: string; transaction: string; autocommit: boolean }> =
        [];
      let commitsStarted = 0;
      client.on('commandStarted', (event) => {
        if (event.commandName === 'commitTransaction') commitsStarted++;
        if (
          event.commandName === 'insert' &&
          ['paper_orders', 'paper_positions'].includes(event.command.insert)
        ) {
          pending.set(event.requestId, {
            collection: event.command.insert,
            transaction: event.command.txnNumber?.toString(),
            autocommit: event.command.autocommit,
          });
        }
      });
      client.on('commandSucceeded', (event) => {
        const write = pending.get(event.requestId);
        if (write) acknowledged.push(write);
      });
      const interruptedInput = { ...input, idempotencyKey: 'server-restart-order' };
      let barrierError: unknown;
      const interrupted = new PaperTradingService({
        ...base,
        logger: {
          info: () => {
            if (crashed) return;
            try {
              expect(acknowledged).toMatchObject([
                { collection: 'paper_orders', autocommit: false },
                { collection: 'paper_positions', autocommit: false },
              ]);
              expect(acknowledged[0]!.transaction).toBeTruthy();
              expect(acknowledged[0]!.transaction).toBe(acknowledged[1]!.transaction);
              expect(commitsStarted).toBe(0);
              // Both writes were acknowledged, but the callback cannot commit until
              // this synchronous barrier returns. Kill only our own mongod container.
              docker('kill', '--signal', 'SIGKILL', container);
              crashed = true;
              expect(docker('inspect', '--format', '{{.State.ExitCode}}', container)).toBe('137');
              docker('start', container);
              waitForPrimary();
              expect(docker('port', container, '27017/tcp')).toBe(`127.0.0.1:${port}`);
              const counts = docker(
                'exec',
                container,
                'mongosh',
                '--quiet',
                '--eval',
                'const d=db.getSiblingDB("paper_restart_test"); print(JSON.stringify([d.paper_orders.countDocuments({idempotencyKey:"server-restart-order"}),d.paper_positions.countDocuments({status:"open"})]))',
              );
              expect(JSON.parse(counts)).toEqual([0, 0]);
            } catch (error) {
              barrierError = error;
              throw error;
            }
          },
        },
      });
      let attemptError: unknown;
      try {
        await interrupted.createOrder(interruptedInput);
      } catch (error) {
        attemptError = error;
      }
      if (barrierError) throw barrierError;
      expect(crashed).toBe(true);

      // A fresh client tests post-restart recovery even if the interrupted call failed.
      await client.close();
      client = new MongoClient(uri, { serverSelectionTimeoutMS: 30_000 });
      await client.connect();
      const recoveredDb = client.db(db.databaseName);
      const recovered = new PaperTradingService({ ...base, db: recoveredDb });
      expect(await recovered.getKillSwitch()).toMatchObject({ enabled: false, reason: 'preserve' });
      expect(
        await recoveredDb.collection('paper_orders').findOne({ orderId: prior.order.orderId }),
      ).toMatchObject({ status: 'closed', positionId: prior.position!.positionId });
      expect(
        await recoveredDb
          .collection('paper_positions')
          .findOne({ positionId: prior.position!.positionId }),
      ).toMatchObject({ status: 'closed' });
      expect(
        await recoveredDb.collection('paper_trades').findOne({ tradeId: priorClose.trade.tradeId }),
      ).toMatchObject({ positionId: prior.position!.positionId, realizedPnL: 87.48 });
      const retry = await recovered.createOrder(interruptedInput);
      expect(
        await recoveredDb
          .collection('paper_orders')
          .countDocuments({ idempotencyKey: interruptedInput.idempotencyKey }),
      ).toBe(1);
      expect(
        await recoveredDb
          .collection('paper_positions')
          .countDocuments({ orderId: retry.order.orderId }),
      ).toBe(1);
      expect((await recovered.createOrder(interruptedInput)).duplicate).toBe(true);
      expect(before.balance).toBe(10087.48);
      expect((await recovered.getAccountState()).balance).toBe(10086.85);
      await recovered.setKillSwitch(true, 'after-restart');
      await expect(
        recovered.createOrder({ ...input, idempotencyKey: 'blocked-after-restart' }),
      ).rejects.toMatchObject({ code: 'KILL_SWITCH' });
      expect(
        await recoveredDb
          .collection('paper_orders')
          .countDocuments({ idempotencyKey: 'blocked-after-restart' }),
      ).toBe(0);
      // The first attempt may succeed through driver retry or fail; both require
      // the same exactly-once outcome above, not a particular driver error.
      if (attemptError) expect(attemptError).toBeInstanceOf(MongoError);
      console.info(
        `Server SIGKILL recovery: first attempt ${attemptError ? 'failed' : 'succeeded'}, fresh retry duplicate=${retry.duplicate}`,
      );
    } finally {
      try {
        await client?.close();
      } finally {
        // Never remove a container unless its random name and ownership label match.
        cleanup();
      }
    }
  }, 240_000);
});
