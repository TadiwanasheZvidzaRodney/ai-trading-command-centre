import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { expect, it } from 'vitest';
import { evaluateGovernance } from './governance.js';
import type { Observer } from './journal.js';

const uri = process.env.MONGODB_TEST_URI;
const time = Date.parse('2026-12-29T09:00:00Z');
const zero = '0.00000000';
const calendar = {
  getCalendar: async () => {
    throw new Error('Unavailable test calendar');
  },
};
const tick = JSON.parse(
  readFileSync(new URL('../../../../mt5/Fixtures/observation.json', import.meta.url), 'utf8'),
).tick;
function device(
  id: string,
  equity: string,
  now: number,
  digest: string,
  generation: number,
): Observer {
  const timestamp = new Date(now).toISOString();
  return {
    _id: id,
    ownerId: 'alice',
    name: 'isolated fixture',
    symbol: 'XAUUSD',
    verifier: 'test',
    generation,
    stream: { id: randomUUID(), nonce: 'boot', opened: now },
    last: {
      broker: {
        baseCurrency: 'XAU',
        profitCurrency: 'USD',
        marginCurrency: 'USD',
        accountCurrency: 'USD',
        tickSize: '0.01000000',
        tickValueLoss: '1.000000000000',
        tickValueProfit: '1.000000000000',
        volumeMin: '0.01000000',
        volumeStep: '0.01000000',
        volumeMax: '50.00000000',
        contractSize: '100.00000000',
        stopsLevel: 10,
        freezeLevel: 5,
      },
      sequence: 1,
      digest,
      received: now,
      observed: now,
      connected: true,
      version: 'test',
    },
    quote: { tick, time: now, spreadPoints: '25', digits: 2, point: '0.01' },
    journal: {
      key: 'f'.repeat(64),
      digest,
      generation,
      sequence: 1,
      received: timestamp,
      snapshot: {
        observedAtUtc: timestamp,
        currency: 'USD',
        mode: 'ACCOUNT_MARGIN_MODE_RETAIL_HEDGING',
        balance: equity,
        equity,
        margin: zero,
        freeMargin: equity,
        positions: [],
        total: 0,
        through: 0,
      },
    },
  };
}

it.skipIf(!uri)(
  'persists account-scoped shadow locks under concurrent evaluation and reconnection',
  async () => {
    const url = new URL(uri!);
    if (
      url.protocol !== 'mongodb:' ||
      url.hostname !== '127.0.0.1' ||
      !url.port ||
      url.port === '27017' ||
      url.username ||
      url.password ||
      !['/', ''].includes(url.pathname) ||
      url.searchParams.get('replicaSet') !== 'task014rs' ||
      url.searchParams.get('directConnection') !== 'true'
    )
      throw new Error('Disposable local replica required');
    const client = await MongoClient.connect(uri!);
    const dbName = 'atc_governance_' + randomUUID().replaceAll('-', '');
    try {
      const hello = await client.db('admin').command({ hello: 1 });
      if (hello.setName !== 'task014rs' || !hello.isWritablePrimary)
        throw new Error('Disposable primary required');
      const db = client.db(dbName);
      const observers = db.collection<Observer>('mt5_devices');
      const id = randomUUID();
      await observers.insertOne(device(id, '100.00000000', time, 'a'.repeat(64), 1));
      const initial = await evaluateGovernance(db, 'alice', id, calendar, 15, time);
      expect(initial.locks).toEqual([]);
      expect(initial.blocks).toContain('calendar-unavailable');
      expect(initial.executionAllowed).toBe(false);
      const later = time + 1000;
      await observers.replaceOne({ _id: id }, device(id, '94.00000000', later, 'b'.repeat(64), 1));
      const concurrent = await Promise.all(
        [1, 2].map(() => evaluateGovernance(db, 'alice', id, calendar, 15, later)),
      );
      expect(concurrent.every((r) => !r.executionAllowed)).toBe(true);
      const locked = await evaluateGovernance(db, 'alice', id, calendar, 15, later);
      expect(locked.locks).toEqual(['daily-observed-loss', 'observed-drawdown']);
      const books = db.collection('mt5_shadow_governance');
      expect(await books.countDocuments()).toBe(1);
      const original = await books.findOne({});
      const newId = randomUUID();
      const recovered = later + 86400000;
      await observers.insertOne(device(newId, '110.00000000', recovered, 'c'.repeat(64), 2));
      const fresh = await MongoClient.connect(uri!);
      try {
        const again = await evaluateGovernance(
          fresh.db(dbName),
          'alice',
          newId,
          calendar,
          15,
          recovered,
        );
        expect(again.locks).toEqual(locked.locks);
        expect(again.executionAllowed).toBe(false);
        expect(again.localExecutorEnforced).toBe(false);
        expect(await books.countDocuments()).toBe(1);
        expect((await books.findOne({}))?.revision).toBeGreaterThan(original?.revision);
        await expect(
          evaluateGovernance(fresh.db(dbName), 'bob', newId, calendar, 15, recovered),
        ).rejects.toMatchObject({ statusCode: 404 });
      } finally {
        await fresh.close();
      }
    } finally {
      await client.db(dbName).dropDatabase();
      await client.close();
    }
  },
  30000,
);
