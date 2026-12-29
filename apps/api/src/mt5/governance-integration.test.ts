import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { expect, it } from 'vitest';
import { evaluateGovernance } from './governance.js';
import { readGovernanceDiagnostics } from './governance-diagnostics.js';
import { hashToken } from '../auth/session.js';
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
      const missing = await readGovernanceDiagnostics(db, 'alice', id, time);
      expect(missing.governance.record).toBe('missing');
      expect(missing.notifications.status).toBe('unexercised');
      expect(await db.collection('mt5_shadow_governance').countDocuments()).toBe(0);
      expect(missing.observer.ledgerComplete).toBe(true);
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
      const target = '1'.repeat(64),
        noticeId = hashToken(
          JSON.stringify(['alice', 'risk', 'shadow/' + id + '/daily-observed-loss']),
        );
      await db.collection<{ _id: string; ownerId: string }>('mt5_push_devices').insertMany([
        { _id: target, ownerId: 'alice' },
        { _id: '2'.repeat(64), ownerId: 'bob' },
      ]);
      await db
        .collection<{ _id: string; ownerId: string; category: string }>('mt5_notifications')
        .insertOne({ _id: noticeId, ownerId: 'alice', category: 'risk' });
      await db
        .collection<{ _id: string; done: boolean; attempts: number }>('mt5_push_receipts')
        .insertOne({ _id: hashToken(target + noticeId), done: true, attempts: 1 });
      const diagnostic = await readGovernanceDiagnostics(db, 'alice', id, later);
      expect(diagnostic.governance).toMatchObject({
        record: 'observed',
        accountUniqueIndex: 'verified',
        revision: original?.revision,
        locks: locked.locks,
      });
      expect(diagnostic.notifications).toMatchObject({
        scopedExpected: 2,
        matchingNotices: 1,
        pushTargets: 1,
        matchingReceipts: 1,
        acceptedReceipts: 1,
        attemptCapRespected: true,
        status: 'observed',
      });
      expect(diagnostic.executionAllowed).toBe(false);
      expect(diagnostic.localEnforcementVerified).toBe(false);
      expect(JSON.stringify(diagnostic)).not.toContain('f'.repeat(64));
      expect(JSON.stringify(diagnostic)).not.toContain(target);
      await expect(readGovernanceDiagnostics(db, 'bob', id, later)).rejects.toMatchObject({
        statusCode: 404,
      });
      const stale = await readGovernanceDiagnostics(db, 'alice', id, later + 120000);
      expect(stale.observer.currentJournal).toBe(false);
      expect(stale.observer.ledgerComplete).toBeNull();
      expect(stale.governance.locks).toEqual(locked.locks);
      expect(await books.findOne({})).toEqual(original);
      expect(await db.collection('mt5_notifications').countDocuments()).toBe(1);
      expect(await db.collection('mt5_push_receipts').countDocuments()).toBe(1);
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
