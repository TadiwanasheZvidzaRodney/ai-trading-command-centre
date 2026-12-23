import type { Db } from 'mongodb';
import { z } from 'zod';
import { hashToken } from '../auth/session.js';
import { AppError } from '../errors.js';
import type { Device } from './service.js';

const ticket = z.string().regex(/^[1-9]\d{0,19}$/);
const reference = z.union([ticket, z.literal('0')]);
const money = z.string().regex(/^-?\d{1,16}\.\d{8}$/);
const symbol = z.string().regex(/^[a-zA-Z0-9._#-]{1,64}$/);
const position = z.strictObject({
  ticket,
  positionId: ticket,
  symbol,
  side: z.enum(['POSITION_TYPE_BUY', 'POSITION_TYPE_SELL']),
  volume: money,
  open: money,
  current: money,
  profit: money,
  swap: money,
});
const deal = z.strictObject({
  ticket,
  order: reference,
  positionId: reference,
  symbol: z.union([symbol, z.literal('')]),
  brokerTimeMs: z.int().positive(),
  type: z.string().regex(/^DEAL_TYPE_[A-Z_]{1,48}$/),
  entry: z.enum(['DEAL_ENTRY_IN', 'DEAL_ENTRY_OUT', 'DEAL_ENTRY_INOUT', 'DEAL_ENTRY_OUT_BY']),
  volume: money,
  price: money,
  profit: money,
  commission: money,
  fee: money,
  swap: money,
});
const unique = (rows: { ticket: string }[]) =>
  new Set(rows.map((r) => r.ticket)).size === rows.length;
export const journalBatch = z
  .strictObject({
    version: z.literal(1),
    accountMode: z.literal('demo'),
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    streamId: z.uuid(),
    generation: z.int().positive(),
    sequence: z.int().positive(),
    snapshot: z.strictObject({
      observedAtUtc: z.iso.datetime(),
      currency: z.string().regex(/^[A-Z0-9]{3,12}$/),
      mode: z.enum([
        'ACCOUNT_MARGIN_MODE_RETAIL_NETTING',
        'ACCOUNT_MARGIN_MODE_RETAIL_HEDGING',
        'ACCOUNT_MARGIN_MODE_EXCHANGE',
      ]),
      balance: money,
      equity: money,
      margin: money,
      freeMargin: money,
      positions: z.array(position).max(64).refine(unique),
      through: z.int().nonnegative(),
      total: z.int().nonnegative(),
    }),
    deals: z.array(deal).max(24).refine(unique),
  })
  .refine((b) => b.snapshot.through <= b.snapshot.total && b.snapshot.through >= b.deals.length);
type Batch = z.infer<typeof journalBatch>;
type Journal = {
  key: string;
  generation: number;
  sequence: number;
  digest: string;
  received: string;
  snapshot: Batch['snapshot'];
};
export type Observer = Device & { journal?: Journal };
type Row = Batch['deals'][number] & { _id: string; account: string };
const conflict = () =>
  new AppError(409, 'MT5_JOURNAL_CONFLICT', 'Check account binding and restart Observer');
const unavailable = () =>
  new AppError(503, 'MT5_JOURNAL_UNAVAILABLE', 'Journal storage unavailable');

export function checkpoint(d: Observer, b: Batch): Journal | null {
  const key = hashToken(JSON.stringify([d.ownerId, b.binding]));
  const digest = hashToken(JSON.stringify(b));
  const prior = d.journal;
  if (
    !d.verifier ||
    d.stream?.id !== b.streamId ||
    d.generation !== b.generation ||
    (prior && (prior.key !== key || prior.snapshot.currency !== b.snapshot.currency))
  )
    throw conflict();
  if (prior?.digest === digest) return null;
  const last = prior?.generation === b.generation ? prior.sequence : 0;
  if (b.sequence !== last + 1) throw conflict();
  return {
    key,
    digest,
    generation: b.generation,
    sequence: b.sequence,
    snapshot: b.snapshot,
    received: new Date().toISOString(),
  };
}

export async function saveJournal(db: Db, d: Observer, b: Batch) {
  const journal = checkpoint(d, b);
  if (!journal) return;
  const account = journal.key;
  try {
    await db.client.withSession((session) =>
      session.withTransaction(
        async () => {
          const gate = await db.collection<Observer>('mt5_devices').updateOne(
            {
              _id: d._id,
              ownerId: d.ownerId,
              verifier: d.verifier,
              generation: b.generation,
              'stream.id': b.streamId,
              'journal.digest': d.journal?.digest ?? { $exists: false },
            },
            { $set: { journal } },
            { session },
          );
          if (!gate.matchedCount) throw conflict();
          if (b.deals.length)
            await db.collection<Row>('mt5_deals').bulkWrite(
              b.deals.map((row) => {
                const _id = account + ':' + row.ticket;
                return {
                  replaceOne: {
                    filter: { _id },
                    replacement: { ...row, _id, account },
                    upsert: true,
                  },
                };
              }),
              { session },
            );
        },
        {
          writeConcern: { w: 'majority' },
          readConcern: { level: 'snapshot' },
          readPreference: 'primary',
        },
      ),
    );
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw unavailable();
  }
}

export async function readJournal(db: Db, ownerId: string, deviceId: string, page: number) {
  try {
    const device = await db
      .collection<Observer>('mt5_devices')
      .findOne({ _id: deviceId, ownerId }, { projection: { journal: 1 } });
    if (!device?.journal) return { snapshot: null };
    const { key, received, snapshot } = device.journal;
    // Sum signed statement components as decimals. Deposits and withdrawals are cash flows.
    const [result] = await db
      .collection<Row>('mt5_deals')
      .aggregate([
        { $match: { account: key } },
        { $sort: { brokerTimeMs: -1, ticket: -1 } },
        {
          $facet: {
            deals: [{ $skip: page * 50 }, { $limit: 50 }, { $project: { account: 0, _id: 0 } }],
            totals: [
              {
                $group: {
                  _id: null,
                  count: { $sum: 1 },
                  cashFlow: {
                    $sum: {
                      $cond: [
                        { $eq: ['$type', 'DEAL_TYPE_BALANCE'] },
                        { $toDecimal: '$profit' },
                        0,
                      ],
                    },
                  },
                  netChange: {
                    $sum: {
                      $add: ['profit', 'commission', 'swap', 'fee'].map((field) => ({
                        $toDecimal: '$' + field,
                      })),
                    },
                  },
                },
              },
              {
                $project: {
                  _id: 0,
                  count: 1,
                  cashFlow: { $toString: '$cashFlow' },
                  netChange: { $toString: '$netChange' },
                },
              },
            ],
          },
        },
      ])
      .toArray();
    if (!result) throw unavailable();
    return {
      snapshot,
      received,

      deals: result.deals,
      totals: result.totals[0] ?? { count: 0, cashFlow: '0', netChange: '0' },
    };
  } catch {
    throw unavailable();
  }
}
