import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createConnection, createServer, type Socket } from 'node:net';
import { createEnv } from '@atc/config';
import type { CalendarService } from '@atc/economic-calendar';
import type { MarketDataService } from '@atc/market-data';
import { BSON, MongoClient } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { PaperTradingService } from '../paper-trading/service.js';
import { ensureIndexes } from './indexes.js';
import { migratePaperLifecycle } from './paper-migrations.js';

interface MongoCommitResponseProxy {
  readonly uri: string;
  readonly droppedResponses: number;
  armDrop(onDrop: () => void): void;
  close(): Promise<void>;
}

function readOpMsgBody(message: Buffer): Record<string, unknown> | undefined {
  if (message.readInt32LE(12) !== 2013) return undefined;
  const flags = message.readInt32LE(16);
  const end = message.length - ((flags & 1) === 1 ? 4 : 0);
  let offset = 20;
  while (offset < end) {
    const sectionKind = message.readUInt8(offset++);
    if (sectionKind === 0) {
      const documentLength = message.readInt32LE(offset);
      if (documentLength < 5 || offset + documentLength > end) {
        throw new Error('Malformed MongoDB OP_MSG document');
      }
      return BSON.deserialize(message.subarray(offset, offset + documentLength));
    }
    if (sectionKind !== 1) throw new Error('Unknown MongoDB OP_MSG section');
    const sectionLength = message.readInt32LE(offset);
    if (sectionLength < 4 || offset + sectionLength > end) {
      throw new Error('Malformed MongoDB OP_MSG sequence');
    }
    offset += sectionLength;
  }
  return undefined;
}

async function createMongoCommitResponseProxy(
  backendPort: number,
): Promise<MongoCommitResponseProxy> {
  const sockets = new Set<Socket>();
  let onDrop: (() => void) | undefined;
  let droppedResponses = 0;
  const server = createServer((client) => {
    sockets.add(client);
    const upstream = createConnection({ host: '127.0.0.1', port: backendPort });
    sockets.add(upstream);
    const commitRequests = new Set<number>();
    let clientBuffer = Buffer.alloc(0);
    let upstreamBuffer = Buffer.alloc(0);
    client.on('error', () => {});
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.on('data', (chunk) => {
      clientBuffer = Buffer.concat([clientBuffer, chunk]);
      while (clientBuffer.length >= 4) {
        const messageLength = clientBuffer.readInt32LE(0);
        if (messageLength < 16 || messageLength > 48 * 1024 * 1024) {
          client.destroy();
          upstream.destroy();
          return;
        }
        if (clientBuffer.length < messageLength) return;
        const message = clientBuffer.subarray(0, messageLength);
        clientBuffer = clientBuffer.subarray(messageLength);
        try {
          const body = readOpMsgBody(message);
          if (body && Object.hasOwn(body, 'commitTransaction')) {
            commitRequests.add(message.readInt32LE(4));
          }
          upstream.write(message);
        } catch {
          client.destroy();
          upstream.destroy();
          return;
        }
      }
    });
    upstream.on('data', (chunk) => {
      upstreamBuffer = Buffer.concat([upstreamBuffer, chunk]);
      while (upstreamBuffer.length >= 4) {
        const messageLength = upstreamBuffer.readInt32LE(0);
        if (messageLength < 16 || messageLength > 48 * 1024 * 1024) {
          client.destroy();
          upstream.destroy();
          return;
        }
        if (upstreamBuffer.length < messageLength) return;
        const message = upstreamBuffer.subarray(0, messageLength);
        upstreamBuffer = upstreamBuffer.subarray(messageLength);
        const responseTo = message.readInt32LE(8);
        const isCommitReply = commitRequests.delete(responseTo);
        try {
          const body = readOpMsgBody(message);
          if (isCommitReply && body && Number(body.ok) === 1 && onDrop) {
            const callback = onDrop;
            onDrop = undefined;
            droppedResponses++;
            callback();
            client.destroy();
            upstream.destroy();
            return;
          }
          client.write(message);
        } catch {
          client.destroy();
          upstream.destroy();
          return;
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback proxy failed to bind');
  return {
    uri: `mongodb://127.0.0.1:${address.port}/?directConnection=true&replicaSet=paperunknownrs`,
    get droppedResponses() {
      return droppedResponses;
    },
    armDrop(callback) {
      if (onDrop) throw new Error('A commit-response drop is already armed');
      onDrop = callback;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

// Explicit opt-in; creates and removes only a uniquely labelled disposable container.
const run = process.env.MONGODB_UNKNOWN_COMMIT_TEST === '1' ? describe : describe.skip;

run('paper recovery after an unknown MongoDB commit result', () => {
  it('recovers the committed order exactly once without losing history or bypassing the kill switch', async () => {
    // This catches a retry that creates a second order/position, or discards committed history.
    const token = randomUUID();
    const name = `atc-paper-unknown-${token}`;
    const label = 'atc.paper-unknown-owner';
    const docker = (...args: string[]) =>
      execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    let client: MongoClient | undefined;
    let recoveryClient: MongoClient | undefined;
    let proxy: MongoCommitResponseProxy | undefined;
    let created = false;
    const cleanup = () => {
      let owner: string | undefined;
      try {
        owner = docker('inspect', '--format', `{{index .Config.Labels "${label}"}}`, name);
      } catch (error) {
        if (created) throw error;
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
        'paperunknownrs',
        '--bind_ip_all',
        '--setParameter',
        'enableTestCommands=1',
      );
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Unexpected container ID');
      created = true;
      docker('start', id);
      const waitForMongo = (script: string) => {
        const deadline = Date.now() + 60_000;
        let lastError: unknown;
        while (Date.now() < deadline) {
          try {
            docker('exec', id, 'mongosh', '--quiet', '--eval', script);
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
        id,
        'mongosh',
        '--quiet',
        '--eval',
        'rs.initiate({_id:"paperunknownrs",members:[{_id:0,host:"127.0.0.1:27017"}]})',
      );
      waitForMongo('if (!db.adminCommand({hello: 1}).isWritablePrimary) quit(1)');
      const published = docker('port', id, '27017/tcp');
      if (!/^127\.0\.0\.1:\d+$/.test(published)) throw new Error('Unexpected published port');
      const port = Number(published.split(':')[1]);
      if (port === 27017) throw new Error('Refusing the default MongoDB port');
      proxy = await createMongoCommitResponseProxy(port);
      const uri = proxy.uri;
      client = new MongoClient(uri, {
        serverSelectionTimeoutMS: 5000,
        timeoutMS: 5000,
        monitorCommands: true,
      });
      await client.connect();
      const db = client.db('paper_unknown_test');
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
      const closed = await service.closePosition(prior.position!.positionId as string, {
        reason: 'manual',
      });
      if (!closed) throw new Error('Prior position could not be closed');
      await service.setKillSwitch(false, 'preserve');
      bid = 1.05;
      expect((await service.getAccountState()).balance).toBe(10087.48);

      // failCommand adds a writeConcernError to the reply *after* executing the
      // commit. The separate mongosh read in the command event is synchronous:
      // it verifies visibility before the driver can issue a commit retry.
      const commitReplies: unknown[] = [];
      const commitStarts: Array<{ transaction: string; session: string }> = [];
      const commitFailures: unknown[] = [];
      let startsAtObservation = 0;
      let observedBeforeRetry: unknown;
      let observationError: unknown;
      client.on('commandStarted', (event) => {
        if (event.commandName === 'commitTransaction') {
          commitStarts.push({
            transaction: event.command.txnNumber.toString(),
            session: JSON.stringify(event.command.lsid),
          });
        }
      });
      client.on('commandSucceeded', (event) => {
        if (event.commandName !== 'commitTransaction') return;
        commitReplies.push(event.reply);
        if (
          !event.reply ||
          typeof event.reply !== 'object' ||
          !('writeConcernError' in event.reply) ||
          observedBeforeRetry ||
          observationError
        )
          return;
        try {
          const output = docker(
            'exec',
            id,
            'mongosh',
            '--quiet',
            '--eval',
            'const d=db.getSiblingDB("paper_unknown_test"); const o=d.paper_orders.findOne({idempotencyKey:"uncertain-order"}); const p=o && d.paper_positions.findOne({orderId:o.orderId}); print(JSON.stringify({order:o && {orderId:o.orderId,positionId:o.positionId,status:o.status},position:p && {orderId:p.orderId,positionId:p.positionId,status:p.status}}))',
          );
          observedBeforeRetry = JSON.parse(output);
          startsAtObservation = commitStarts.length;
        } catch (error) {
          observationError = error;
        }
      });
      client.on('commandFailed', (event) => {
        if (event.commandName === 'commitTransaction') commitFailures.push(event.failure);
      });
      await db.admin().command({
        configureFailPoint: 'failCommand',
        mode: { times: 1 },
        data: {
          failCommands: ['commitTransaction'],
          writeConcernError: {
            code: 64,
            codeName: 'WriteConcernFailed',
            errmsg: 'injected unknown commit result',
          },
          errorLabels: ['UnknownTransactionCommitResult'],
        },
      });
      const first = await service.createOrder({ ...input, idempotencyKey: 'uncertain-order' });
      if (observationError) throw observationError;
      expect(commitReplies[0]).toMatchObject({
        ok: 1,
        writeConcernError: { code: 64 },
        errorLabels: ['UnknownTransactionCommitResult'],
      });
      expect(startsAtObservation).toBe(1);
      expect(commitStarts.length).toBeGreaterThanOrEqual(2);
      expect(commitStarts[0]).toEqual(commitStarts[1]);
      expect(observedBeforeRetry).toEqual({
        order: {
          orderId: first.order.orderId,
          positionId: first.position!.positionId,
          status: 'filled',
        },
        position: {
          orderId: first.order.orderId,
          positionId: first.position!.positionId,
          status: 'open',
        },
      });

      recoveryClient = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
      await recoveryClient.connect();
      const recoveredDb = recoveryClient.db(db.databaseName);
      const recovered = new PaperTradingService({ ...base, db: recoveredDb });
      const retry = await recovered.createOrder({ ...input, idempotencyKey: 'uncertain-order' });
      expect(retry.duplicate).toBe(true);
      expect(retry.order.orderId).toBe(first.order.orderId);
      expect(retry.position!.positionId).toBe(first.position!.positionId);
      expect(
        await recoveredDb
          .collection('paper_orders')
          .countDocuments({ idempotencyKey: 'uncertain-order' }),
      ).toBe(1);
      expect(
        await recoveredDb
          .collection('paper_positions')
          .countDocuments({ orderId: first.order.orderId }),
      ).toBe(1);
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
        await recoveredDb.collection('paper_trades').findOne({ tradeId: closed.trade.tradeId }),
      ).toMatchObject({ positionId: prior.position!.positionId, realizedPnL: 87.48 });
      expect((await recovered.getAccountState()).balance).toBe(10086.85);
      await recovered.setKillSwitch(true, 'after-unknown-commit');
      await expect(
        recovered.createOrder({ ...input, idempotencyKey: 'blocked-order' }),
      ).rejects.toMatchObject({ code: 'KILL_SWITCH' });
      expect(
        await recoveredDb
          .collection('paper_orders')
          .countDocuments({ idempotencyKey: 'blocked-order' }),
      ).toBe(0);

      // Repeated unknown results exhaust a bounded driver retry window; the
      // service must reconcile an order already made durable by MongoDB.
      await recovered.setKillSwitch(false, 'prepare-unresolved-commit');
      await recovered.closePosition(first.position!.positionId as string, { reason: 'manual' });
      const unresolvedKey = 'unresolved-order';
      const commitStart = commitStarts.length;
      const replyStart = commitReplies.length;
      const startSession = client.startSession.bind(client);
      await db.admin().command({
        configureFailPoint: 'failCommand',
        mode: { times: 100_000 },
        data: {
          failCommands: ['commitTransaction'],
          writeConcernError: {
            code: 64,
            codeName: 'WriteConcernFailed',
            errmsg: 'injected unknown commit result',
          },
          errorLabels: ['UnknownTransactionCommitResult'],
        },
      });
      client.startSession = (options = {}) => {
        return startSession({ ...options, defaultTimeoutMS: 1500 });
      };
      const retryWindowStarted = performance.now();
      let unresolvedAttempt: Awaited<ReturnType<PaperTradingService['createOrder']>>;
      try {
        unresolvedAttempt = await service.createOrder({ ...input, idempotencyKey: unresolvedKey });
      } finally {
        client.startSession = startSession;
      }
      const retryWindowElapsed = performance.now() - retryWindowStarted;
      const unresolvedCommits = commitStarts.slice(commitStart);
      const unresolvedReplies = commitReplies.slice(replyStart);
      expect(unresolvedCommits.length).toBeGreaterThan(1);
      expect(retryWindowElapsed).toBeGreaterThanOrEqual(1400);
      expect(unresolvedAttempt.duplicate).toBe(true);
      expect(unresolvedReplies.length).toBeGreaterThan(1);
      expect(
        unresolvedReplies.every(
          (reply) =>
            !!reply &&
            typeof reply === 'object' &&
            'writeConcernError' in reply &&
            'errorLabels' in reply &&
            Array.isArray(reply.errorLabels) &&
            reply.errorLabels.includes('UnknownTransactionCommitResult'),
        ),
      ).toBe(true);
      expect(
        new Set(unresolvedCommits.map(({ transaction, session }) => `${transaction}:${session}`))
          .size,
      ).toBe(1);
      await db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
      const unresolvedOrder = await recoveredDb
        .collection('paper_orders')
        .findOne({ idempotencyKey: unresolvedKey });
      expect(unresolvedOrder).toMatchObject({ status: 'filled' });
      const unresolvedPosition = await recoveredDb
        .collection('paper_positions')
        .findOne({ orderId: unresolvedOrder!.orderId });
      expect(unresolvedPosition).toMatchObject({
        positionId: unresolvedOrder!.positionId,
        status: 'open',
      });
      const reconciled = await recovered.createOrder({ ...input, idempotencyKey: unresolvedKey });
      expect(reconciled.duplicate).toBe(true);
      expect(reconciled.order.orderId).toBe(unresolvedOrder!.orderId);
      expect(reconciled.position!.positionId).toBe(unresolvedPosition!.positionId);
      expect(
        await recoveredDb.collection('paper_orders').countDocuments({
          idempotencyKey: unresolvedKey,
        }),
      ).toBe(1);
      expect(
        await recoveredDb.collection('paper_positions').countDocuments({
          orderId: unresolvedOrder!.orderId,
        }),
      ).toBe(1);
      await recovered.setKillSwitch(true, 'after-unresolved-commit');
      await expect(
        recovered.createOrder({ ...input, idempotencyKey: 'blocked-after-unresolved-commit' }),
      ).rejects.toMatchObject({ code: 'KILL_SWITCH' });
      expect(
        await recoveredDb
          .collection('paper_orders')
          .countDocuments({ idempotencyKey: 'blocked-after-unresolved-commit' }),
      ).toBe(0);

      await recovered.setKillSwitch(false, 'prepare-dropped-commit-response');
      await recovered.closePosition(unresolvedPosition!.positionId as string, { reason: 'manual' });
      const droppedResponseKey = 'dropped-commit-response-order';
      const droppedCommitStart = commitStarts.length;
      const droppedFailureStart = commitFailures.length;
      let droppedCommitObservation: unknown;
      let droppedObservationError: unknown;
      proxy.armDrop(() => {
        try {
          const output = docker(
            'exec',
            id,
            'mongosh',
            '--quiet',
            '--eval',
            `const d=db.getSiblingDB("paper_unknown_test"); const o=d.paper_orders.findOne({idempotencyKey:"${droppedResponseKey}"}); const p=o && d.paper_positions.findOne({orderId:o.orderId}); print(JSON.stringify({order:o && {orderId:o.orderId,positionId:o.positionId,status:o.status},position:p && {orderId:p.orderId,positionId:p.positionId,status:p.status}}))`,
          );
          droppedCommitObservation = JSON.parse(output);
        } catch (error) {
          droppedObservationError = error;
        }
      });
      const droppedAttempt = await service.createOrder({
        ...input,
        idempotencyKey: droppedResponseKey,
      });
      if (droppedObservationError) throw droppedObservationError;
      expect(proxy.droppedResponses).toBe(1);
      expect(commitFailures.length).toBeGreaterThan(droppedFailureStart);
      expect(commitFailures[droppedFailureStart]).toMatchObject({
        name: expect.stringMatching(/MongoNetwork/),
      });
      expect(droppedCommitObservation).toEqual({
        order: {
          orderId: droppedAttempt.order.orderId,
          positionId: droppedAttempt.position!.positionId,
          status: 'filled',
        },
        position: {
          orderId: droppedAttempt.order.orderId,
          positionId: droppedAttempt.position!.positionId,
          status: 'open',
        },
      });
      expect(commitStarts.slice(droppedCommitStart).length).toBeGreaterThanOrEqual(1);
      const droppedRetry = await recovered.createOrder({
        ...input,
        idempotencyKey: droppedResponseKey,
      });
      expect(droppedRetry.duplicate).toBe(true);
      expect(droppedRetry.order.orderId).toBe(droppedAttempt.order.orderId);
      expect(droppedRetry.position!.positionId).toBe(droppedAttempt.position!.positionId);
      expect(
        await recoveredDb.collection('paper_orders').countDocuments({
          idempotencyKey: droppedResponseKey,
        }),
      ).toBe(1);
      expect(
        await recoveredDb.collection('paper_positions').countDocuments({
          orderId: droppedAttempt.order.orderId,
        }),
      ).toBe(1);
    } finally {
      try {
        await Promise.all([client?.close(), recoveryClient?.close()]);
      } finally {
        try {
          await proxy?.close();
        } finally {
          cleanup();
        }
      }
    }
  }, 180_000);
});
