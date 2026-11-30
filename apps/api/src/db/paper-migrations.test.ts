import { describe, expect, it } from 'vitest';
import { migratePaperLifecycle } from './paper-migrations.js';

type Doc = Record<string, unknown>;

class Collection {
  docs: Doc[] = [];
  async findOne(filter: Doc) {
    return this.docs.find((doc) => Object.entries(filter).every(([k, v]) => doc[k] === v)) ?? null;
  }
  async updateMany(filter: Doc, update: Doc) {
    let modifiedCount = 0;
    for (const doc of this.docs) {
      if (Object.entries(filter).every(([key]) => !(key in doc))) {
        Object.assign(doc, update.$set);
        modifiedCount++;
      }
    }
    return { acknowledged: true, matchedCount: modifiedCount, modifiedCount };
  }
  async updateOne(filter: Doc, update: Doc, options: { upsert?: boolean } = {}) {
    let doc = this.docs.find((candidate) =>
      Object.entries(filter).every(([k, v]) => candidate[k] === v),
    );
    if (!doc && options.upsert) {
      doc = { ...filter, ...(update.$setOnInsert as Doc) };
      this.docs.push(doc);
    }
    return { acknowledged: true, matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 };
  }
}

function dbFixture() {
  const map = new Map<string, Collection>();
  return {
    db: {
      collection(name: string) {
        let collection = map.get(name);
        if (!collection) {
          collection = new Collection();
          map.set(name, collection);
        }
        return collection;
      },
    },
    collection(name: string) {
      let collection = map.get(name);
      if (!collection) {
        collection = new Collection();
        map.set(name, collection);
      }
      return collection;
    },
  };
}

describe('paper lifecycle migration', () => {
  it('marks existing records as legacy without changing their financial values', async () => {
    const fixture = dbFixture();
    const trade = { tradeId: 'legacy-trade', realizedPnL: 12.34, costs: 4.5 };
    fixture.collection('paper_trades').docs.push(trade);
    await migratePaperLifecycle(fixture.db as never);
    expect(trade).toMatchObject({
      tradeId: 'legacy-trade',
      realizedPnL: 12.34,
      costs: 4.5,
      accountingVersion: 1,
      legacyRecord: true,
    });
    expect(fixture.collection('schema_migrations').docs).toHaveLength(1);
  });

  it('is idempotent and only tags previously unversioned records', async () => {
    const fixture = dbFixture();
    const currentTrade = { tradeId: 'current', realizedPnL: 50, accountingVersion: 2 };
    const order = { orderId: 'old-order', status: 'pending', quantity: 9000 };
    fixture.collection('paper_trades').docs.push(currentTrade);
    fixture.collection('paper_orders').docs.push(order);
    await migratePaperLifecycle(fixture.db as never);
    await migratePaperLifecycle(fixture.db as never);
    expect(currentTrade).toEqual({ tradeId: 'current', realizedPnL: 50, accountingVersion: 2 });
    expect(order).toMatchObject({
      orderId: 'old-order',
      status: 'pending',
      quantity: 9000,
      lifecycleVersion: 1,
      legacyRecord: true,
    });
    expect(fixture.collection('schema_migrations').docs).toHaveLength(1);
  });
});
