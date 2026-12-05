// Child process for the disposable-Mongo scheduler integration test only.
import { createEnv } from '@atc/config';
import type { MarketDataService } from '@atc/market-data';
import { writeSync } from 'node:fs';
import { MongoConnection } from '../mongo.js';
import { ensureIndexes } from '../indexes.js';
import { migratePaperLifecycle } from '../paper-migrations.js';
import { buildServer } from '../../server.js';

async function main() {
  const uri = process.env.TEST_MONGO_URI!;
  const url = new URL(uri);
  if (
    url.protocol !== 'mongodb:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.port === '27017' ||
    url.username ||
    url.password ||
    url.searchParams.get('replicaSet') !== 'paperschedulerrs' ||
    url.searchParams.get('directConnection') !== 'true'
  )
    throw new Error('Invalid disposable MongoDB address');
  const name = process.env.TEST_DB_NAME!;
  if (!/^paper_scheduler_[a-f0-9]{32}$/.test(name)) throw new Error('Invalid test database');

  const env = createEnv({
    NODE_ENV: 'test',
    MONGODB_URI: uri,
    MONGODB_DB: name,
    SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
    AUTH_MODE: 'disabled',
    LIVE_TRADING_ENABLED: 'false',
    // Test-only mutation used to demonstrate that missing scheduler startup is detected.
    ENABLE_SCHEDULER: process.env.TEST_DISABLE_SCHEDULER === '1' ? 'false' : 'true',
    PAPER_EVAL_INTERVAL_SECONDS: '10',
  });
  const closeBarrier = process.env.TEST_CLOSE_BARRIER === '1';
  const monitoredUri = new URL(uri);
  if (closeBarrier) {
    const appName = process.env.TEST_APP_NAME ?? '';
    if (!/^atc-scheduler-[a-f0-9-]{36}$/.test(appName)) throw new Error('Invalid test app name');
    monitoredUri.searchParams.set('appName', appName);
    monitoredUri.searchParams.set('monitorCommands', 'true');
  }
  const mongo = new MongoConnection(monitoredUri.toString(), name);
  await mongo.connect();
  await migratePaperLifecycle(mongo.db);
  await ensureIndexes(mongo.db);
  if (closeBarrier) {
    type Write = {
      collection: string;
      command: string;
      session: string;
      transaction: string;
      autocommit: boolean;
      acknowledged?: number;
      upserted?: boolean;
      closedValue?: boolean;
      modified?: number;
    };
    const pending = new Map<number, Write>();
    const writes: Write[] = [];
    let commitsStarted = 0;
    const client = mongo.db.client;
    client.on('commandStarted', (event) => {
      if (event.commandName === 'commitTransaction') commitsStarted++;
      const command = event.command;
      let collection: string | undefined;
      if (
        event.commandName === 'findAndModify' &&
        command.findAndModify === 'paper_positions' &&
        command.update?.$set?.status === 'closed'
      )
        collection = 'paper_positions';
      if (
        event.commandName === 'update' &&
        command.update === 'paper_orders' &&
        command.updates?.[0]?.u?.$set?.status === 'closed'
      )
        collection = 'paper_orders';
      if (
        event.commandName === 'update' &&
        command.update === 'paper_trades' &&
        command.updates?.[0]?.upsert === true
      )
        collection = 'paper_trades';
      if (!collection) return;
      pending.set(event.requestId, {
        collection,
        command: event.commandName,
        session: JSON.stringify(command.lsid?.id),
        transaction: command.txnNumber?.toString() ?? '',
        autocommit: command.autocommit,
      });
    });
    client.on('commandSucceeded', (event) => {
      const write = pending.get(event.requestId);
      if (!write) return;
      pending.delete(event.requestId);
      const reply = event.reply as {
        lastErrorObject?: { n?: number };
        value?: { status?: string };
        n?: number;
        nModified?: number;
        upserted?: unknown[];
      };
      write.acknowledged = write.command === 'findAndModify' ? reply.lastErrorObject?.n : reply.n;
      if (write.collection === 'paper_positions')
        write.closedValue = reply.value?.status === 'closed';
      if (write.collection === 'paper_orders') write.modified = reply.nModified;
      if (write.collection === 'paper_trades') write.upserted = reply.upserted?.length === 1;
      writes.push(write);
      if (write.collection !== 'paper_trades') return;
      // This synchronous pipe write and event-loop block happen inside the
      // driver event, before it yields the write result to the transaction.
      writeSync(
        1,
        `${JSON.stringify({
          phase: 'close-writes-acknowledged',
          writes: writes.map(
            ({ collection, command, acknowledged, upserted, closedValue, modified }) => ({
              collection,
              command,
              acknowledged,
              upserted,
              closedValue,
              modified,
            }),
          ),
          session: writes[0]?.session,
          transaction: writes[0]?.transaction,
          sameSession:
            writes.length === 3 &&
            !!writes[0]?.session &&
            writes.every((item) => item.session === writes[0]?.session),
          sameTransaction:
            writes.length === 3 &&
            !!writes[0]?.transaction &&
            writes.every((item) => item.transaction === writes[0]?.transaction),
          autocommit: writes.every((item) => item.autocommit === false) ? false : true,
          commitsStarted,
        })}\n`,
      );
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    });
  }
  const marketData = {
    getQuotes: async (instruments: readonly string[]) => {
      const fixture = await mongo.db.collection('test_quote').findOne({ fixture: 'current' });
      if (!fixture || typeof fixture.bid !== 'number') throw new Error('Missing fixture quote');
      const bid = fixture.bid;
      if (fixture.pause === true) {
        process.send?.({ phase: 'quote-barrier', instruments, bid });
        // The parent must kill this process; this evaluation cannot resume.
        await new Promise<never>(() => {});
      }
      const at = new Date().toISOString();
      return {
        fetchedAt: at,
        errors: [],
        quotes: instruments.map((instrument) => ({
          instrument,
          bid,
          ask: bid + 0.0001,
          mid: bid + 0.00005,
          spread: 0.0001,
          provider: { id: 'fixture', displayName: 'Fixture', quality: 'reference' },
          observedAt: at,
          fetchedAt: at,
          ageSeconds: 0,
          stale: false,
          quality: 'reference',
          proxy: false,
          cached: false,
        })),
      };
    },
  } as unknown as MarketDataService;
  const app = await buildServer({ env, db: mongo, marketData, logger: false });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  process.send?.({ ready: true, address });
}

void main().catch(() => {
  // Never emit environment values, database URLs, or application logs.
  process.send?.({ ready: false });
  process.exitCode = 1;
});
