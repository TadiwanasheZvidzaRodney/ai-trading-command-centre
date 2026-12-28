import type { Db, Document } from 'mongodb';

type AuditTotals = { documents: number; duplicateGroups: number; extraDocuments: number };
type JournalDevice = {
  ownerId: string;
  journal?: { key: string; snapshot?: { positions?: { ticket: string }[] } };
};

async function inspect(db: Db, name: string, scope: Document, keys: string[], indexName: string) {
  const collection = db.collection(name);
  const grouping = Object.fromEntries(keys.map((key) => [key, '$' + key]));
  const [counts] = await collection
    .aggregate<AuditTotals>(
      [
        { $match: scope },
        { $group: { _id: grouping, n: { $sum: 1 } } },
        {
          $group: {
            _id: null,
            documents: { $sum: '$n' },
            duplicateGroups: { $sum: { $cond: [{ $gt: ['$n', 1] }, 1, 0] } },
            extraDocuments: { $sum: { $subtract: ['$n', 1] } },
          },
        },
        { $project: { _id: 0 } },
      ],
      { maxTimeMS: 10000 },
    )
    .toArray();
  const expected = indexName === '_id_' ? ['_id'] : keys;
  let index: 'verified' | 'missing' | 'unavailable' = 'unavailable';
  try {
    const indexes = await collection.listIndexes({ maxTimeMS: 10000 }).toArray();
    const found = indexes.find((item) => item.name === indexName);
    index =
      found &&
      (indexName === '_id_' || found.unique === true) &&
      !found.sparse &&
      !found.partialFilterExpression &&
      Object.keys(found.key).join(',') === expected.join(',') &&
      expected.every((key) => found.key[key] === 1)
        ? 'verified'
        : 'missing';
  } catch (error) {
    if ((error as { code?: number }).code === 26) index = 'missing';
  }
  return {
    collection: name,
    ...(counts ?? { documents: 0, duplicateGroups: 0, extraDocuments: 0 }),
    index,
  };
}

/** On-demand owner-scoped read-only audit. Never returns account keys or raw documents. */
export async function duplicateAudit(db: Db, ownerId: string) {
  const devices = await db
    .collection<JournalDevice>('mt5_devices')
    .find(
      { ownerId },
      { projection: { _id: 0, 'journal.key': 1, 'journal.snapshot.positions.ticket': 1 } },
    )
    .toArray();
  const journals = devices.flatMap((d) => (d.journal ? [d.journal] : []));
  const accounts = [...new Set(journals.map((j) => j.key).filter(Boolean))];
  const dealScope = { account: { $in: accounts } };
  const [candles, revisions, deals, nonCanonicalDealIds] = await Promise.all([
    inspect(
      db,
      'mt5_candles',
      { ownerId },
      ['ownerId', 'deviceId', 'timeframe', 'openUtc'],
      'mt5_candle_open',
    ),
    inspect(
      db,
      'mt5_candle_revisions',
      { ownerId },
      ['ownerId', 'deviceId', 'timeframe', 'openUtc', 'revision'],
      'mt5_revision',
    ),
    inspect(db, 'mt5_deals', dealScope, ['account', 'ticket'], '_id_'),
    db.collection('mt5_deals').countDocuments(
      {
        ...dealScope,
        $expr: {
          $or: [
            { $ne: [{ $type: '$ticket' }, 'string'] },
            {
              $ne: [
                '$_id',
                {
                  $concat: [
                    '$account',
                    ':',
                    { $convert: { input: '$ticket', to: 'string', onError: '', onNull: '' } },
                  ],
                },
              ],
            },
          ],
        },
      },
      { maxTimeMS: 10000 },
    ),
  ]);
  const duplicatePositionTickets = journals.reduce((total, j) => {
    const tickets = (j.snapshot?.positions ?? []).map((p) => p.ticket);
    return total + tickets.length - new Set(tickets).size;
  }, 0);
  return {
    checked: Date.now(),
    collections: [candles, revisions, deals],
    deviceCount: devices.length,
    journalSnapshots: journals.length,
    duplicatePositionTickets,
    nonCanonicalDealIds,
  };
}
