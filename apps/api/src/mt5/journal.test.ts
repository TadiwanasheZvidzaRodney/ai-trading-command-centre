import { ledger } from './reconcile.js';
import { saveReview, reviews } from './reviews.js';
import { readChallenge, saveChallenge } from './challenge.js';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { describe, it, expect } from 'vitest';
import { journalBatch, checkpoint, saveJournal, readJournal } from './journal.js';
import type { Device } from './service.js';

const streamId = randomUUID();
const d: Device = {
  _id: randomUUID(),
  ownerId: 'alice',
  name: 'demo',
  symbol: 'XAUUSD',
  generation: 1,
  stream: { id: streamId, nonce: 'boot', opened: 0 },
  verifier: 'test',
  last: null,
  quote: null,
};
const zero = '0.00000000';
const position = {
  ticket: '123',
  positionId: '12',
  side: 'POSITION_TYPE_BUY',
  symbol: d.symbol,
  volume: '1.00000000',
  open: '2000.00000000',
  current: '2001.00000000',
  profit: '100.00000000',
  swap: zero,
};
const open = {
  ticket: '9007199254740993',
  order: '10',
  positionId: '12',
  symbol: d.symbol,
  brokerTimeMs: 1780000000001,
  type: 'DEAL_TYPE_BUY',
  entry: 'DEAL_ENTRY_IN',
  volume: position.volume,
  price: position.open,
  profit: zero,
  commission: '-1.00000000',
  swap: zero,
  fee: zero,
};
const deals = [
  {
    ...open,
    ticket: '1',
    order: '0',
    positionId: '0',
    symbol: '',
    brokerTimeMs: 1780000000000,
    type: 'DEAL_TYPE_BALANCE',
    price: zero,
    volume: zero,
    profit: '1000.00000000',
    commission: zero,
  },
  open,
  {
    ...open,
    ticket: '3',
    order: '11',
    brokerTimeMs: 1780000000002,
    type: 'DEAL_TYPE_SELL',
    entry: 'DEAL_ENTRY_OUT',
    volume: '0.50000000',
    profit: '20.00000000',
    fee: '-0.25000000',
    swap: '-0.50000000',
  },
  {
    ...open,
    ticket: '4',
    order: '14',
    brokerTimeMs: 1780000000003,
    type: 'DEAL_TYPE_SELL',
    entry: 'DEAL_ENTRY_INOUT',
    profit: '-5.00000000',
  },
];
const batch = journalBatch.parse({
  version: 1,
  accountMode: 'demo',
  binding: 'a'.repeat(64),
  streamId,
  generation: 1,
  sequence: 1,
  deals,
  snapshot: {
    observedAtUtc: '2026-12-20T11:00:00Z',
    currency: 'USD',
    mode: 'ACCOUNT_MARGIN_MODE_RETAIL_NETTING',
    balance: '1011.25000000',
    equity: '1011.25000000',
    margin: '10.00000000',
    freeMargin: '1001.25000000',
    positions: [{ ...position, side: 'POSITION_TYPE_SELL', volume: '0.50000000', profit: zero }],
    total: 4,
    through: 4,
  },
});
describe('Observer journal boundary', () => {
  it('rejects live accounts, raw identity fields, lossy tickets, duplicates and oversized batches', () => {
    for (const change of [
      { accountMode: 'live' },
      { login: 123 },
      { deals: [{ ...open, ticket: 12 }] },
      { deals: [open, open] },
      {
        deals: Array.from({ length: 25 }, (_, i) => ({ ...open, ticket: String(i + 1) })),
        snapshot: { ...batch.snapshot, total: 25, through: 25 },
      },
    ])
      expect(journalBatch.safeParse({ ...batch, ...change }).success).toBe(false);
  });
  it('acknowledges identical retries only and fences credentials, account changes and sequence gaps', () => {
    const journal = checkpoint(d, batch)!;
    const current = { ...d, journal };
    expect(checkpoint(current, batch)).toBeNull();
    for (const change of [{ sequence: 3 }, { sequence: 2, binding: 'b'.repeat(64) }, { deals: [] }])
      expect(() => checkpoint(current, { ...batch, ...change })).toThrow();
    expect(() => checkpoint({ ...current, verifier: null }, batch)).toThrow();
    expect(() => checkpoint({ ...current, generation: 2 }, batch)).toThrow();
    expect(checkpoint({ ...current, generation: 2 }, { ...batch, generation: 2 })).toBeTruthy();
  });
});
const uri = process.env.MONGODB_TEST_URI;
it.skipIf(!uri)(
  'reconciles netting and hedging through overlaps, restart, re-pair and a credential race',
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
    try {
      const hello = await client.db('admin').command({ hello: 1 });
      if (hello.setName !== 'task014rs' || !hello.isWritablePrimary)
        throw new Error('Expected isolated primary');
      const db = client.db('journal_' + randomUUID().replaceAll('-', ''));
      if ((await db.listCollections().toArray()).length) throw new Error('Expected empty fixture');
      const devices = db.collection<Device>('mt5_devices');
      await devices.insertOne(d);
      const reload = async () => (await devices.findOne({ _id: d._id }))!;
      await saveJournal(db, d, batch);
      await saveJournal(db, await reload(), batch);
      await saveJournal(db, await reload(), { ...batch, sequence: 2, deals: batch.deals.slice(1) });
      const next = randomUUID();
      await devices.updateOne({ _id: d._id }, { $set: { generation: 2, 'stream.id': next } });
      await saveJournal(db, await reload(), { ...batch, generation: 2, streamId: next });
      const result = await readJournal(db, d.ownerId, d._id, 0);
      expect(result.totals).toEqual({
        count: 4,
        cashFlow: '1000.00000000',
        netChange: batch.snapshot.balance,
      });
      expect(result.deals[2].ticket).toBe(open.ticket);
      expect(JSON.stringify(result)).not.toContain(batch.binding);
      expect((await readJournal(db, 'bob', d._id, 0)).snapshot).toBeNull();
      const paired = { ...d, _id: randomUUID() };
      await devices.insertOne(paired);
      await saveJournal(db, paired, batch);
      expect(await db.collection('mt5_deals').countDocuments()).toBe(4);
      const hedge = { ...d, _id: randomUUID() };
      await devices.insertOne(hedge);
      const hedged = journalBatch.parse({
        ...batch,
        binding: 'c'.repeat(64),
        snapshot: {
          ...batch.snapshot,
          mode: 'ACCOUNT_MARGIN_MODE_RETAIL_HEDGING',
          positions: [
            position,
            { ...position, ticket: '125', positionId: '15', side: 'POSITION_TYPE_SELL' },
          ],
        },
      });
      await saveJournal(db, hedge, hedged);
      expect((await readJournal(db, d.ownerId, hedge._id, 0)).snapshot?.positions).toHaveLength(2);
      const stale = await reload();
      await devices.updateOne({ _id: d._id }, { $set: { verifier: null } });
      await expect(
        saveJournal(db, stale, {
          ...batch,
          generation: 2,
          streamId: next,
          sequence: 2,
          deals: [{ ...batch.deals[0]!, ticket: '100' }],
        }),
      ).rejects.toThrow();
      expect(await db.collection('mt5_deals').countDocuments()).toBe(8);
      expect((await db.listCollections().toArray()).map((c) => c.name).sort()).toEqual([
        'mt5_deals',
        'mt5_devices',
      ]);
      const replay = await ledger(db, d.ownerId, paired._id);
      expect(replay.trades).toHaveLength(1);
      expect(replay.trades[0]?.net).toBe('11.75000000');
      await expect(ledger(db, 'bob', paired._id)).rejects.toThrow();
      await expect(ledger(db, d.ownerId, d._id)).rejects.toThrow();
      await expect(ledger(db, d.ownerId, hedge._id)).rejects.toThrow();
      const note = {
        id: replay.trades[0]!.id,
        revision: 0,
        initialRisk: 5,
        strategy: 'Gold',
        risk: true,
        setup: true,
        discipline: true,
        note: 'Test',
      };
      await saveReview(db, d.ownerId, paired._id, note);
      await expect(saveReview(db, d.ownerId, paired._id, note)).rejects.toThrow('Review changed');
      expect(await reviews(db).countDocuments({ ownerId: d.ownerId })).toBe(1);
      const first = { revision: 0, trades: [] };
      const saved = await saveChallenge(db, d.ownerId, first);
      expect(await readChallenge(db, d.ownerId)).toEqual(saved);
      expect(await readChallenge(db, 'other-owner')).toEqual(first);
      await expect(saveChallenge(db, d.ownerId, first)).rejects.toThrow('updated elsewhere');
      expect((await saveChallenge(db, d.ownerId, saved)).revision).toBe(2);
      await db.dropDatabase();
    } finally {
      await client.close();
    }
  },
);
