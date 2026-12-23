import type { Db } from 'mongodb';
import type { z } from 'zod';
import type { journalBatch, Observer } from './journal.js';
import { hashToken } from '../auth/session.js';
import { AppError } from '../errors.js';
type Batch = z.infer<typeof journalBatch>;
export type Deal = Batch['deals'][number];
const units = (s: string) => BigInt(s.replace('.', ''));
const fmt = (n: bigint) => {
  const v = (n < 0n ? -n : n).toString().padStart(9, '0');
  return (n < 0n ? '-' : '') + v.slice(0, -8) + '.' + v.slice(-8);
};
type Leg = {
  start: Deal;
  side: string;
  volume: bigint;
  inQty: bigint;
  inValue: bigint;
  outValue: bigint;
  cost: bigint;
  profit: bigint;
  swap: bigint;
};
const start = (d: Deal, volume: bigint, cost: bigint): Leg => ({
  start: d,
  side: d.type,
  volume,
  inQty: volume,
  inValue: volume * units(d.price),
  outValue: 0n,
  cost,
  profit: 0n,
  swap: 0n,
});
function finish(account: string, leg: Leg, d: Deal) {
  const { start: s, inQty: q } = leg;
  return {
    id: hashToken(JSON.stringify([account, s.positionId, s.ticket])),
    position: s.positionId,
    first: s.ticket,
    last: d.ticket,
    symbol: s.symbol,
    side: leg.side.slice(10),
    opened: s.brokerTimeMs,
    closed: d.brokerTimeMs,
    volume: fmt(q),
    entry: fmt((leg.inValue + q / 2n) / q),
    exit: fmt((leg.outValue + q / 2n) / q),
    fees: fmt(leg.cost),
    swap: fmt(leg.swap),
    profit: fmt(leg.profit),
    net: fmt(leg.cost + leg.swap + leg.profit),
  };
}
export type Closed = ReturnType<typeof finish>;
const conflict = () =>
  new AppError(
    409,
    'MT5_INCOMPLETE',
    'History and open positions do not reconcile. Wait for a complete sync.',
  );
export function reconcile(account: string, rows: Deal[], snapshot: Batch['snapshot']) {
  const unique = new Map(rows.map((d) => [d.ticket, d]));
  if (snapshot.through !== snapshot.total || unique.size !== snapshot.total) throw conflict();
  const open = new Map<string, Leg>(),
    closed: Closed[] = [];
  for (const d of [...unique.values()].sort(
    (a, b) => a.brokerTimeMs - b.brokerTimeMs || Number(BigInt(a.ticket) - BigInt(b.ticket)),
  )) {
    const id = d.positionId;
    if (!['DEAL_TYPE_BUY', 'DEAL_TYPE_SELL'].includes(d.type)) {
      if (d.type.endsWith('_CANCELED') || id !== '0') throw conflict();
      continue;
    }
    const qty = units(d.volume),
      price = units(d.price),
      cost = units(d.commission) + units(d.fee);
    if (id === '0' || !d.symbol || qty <= 0n || price <= 0n) throw conflict();
    let leg = open.get(id);
    if (leg && leg.start.symbol !== d.symbol) throw conflict();
    if (d.entry === 'DEAL_ENTRY_IN') {
      if (!leg) {
        leg = start(d, qty, cost);
        open.set(id, leg);
      } else {
        if (leg.side !== d.type) throw conflict();
        leg.volume += qty;
        leg.inQty += qty;
        leg.inValue += qty * price;
        leg.cost += cost;
      }
      leg.profit += units(d.profit);
      leg.swap += units(d.swap);
      continue;
    }
    if (!leg || leg.side === d.type) throw conflict();
    const reversal = d.entry === 'DEAL_ENTRY_INOUT';
    if (reversal !== qty > leg.volume) throw conflict();
    const closing = reversal ? leg.volume : qty;
    // Realised P&L and swap belong to the closing side. Conserve every fee unit.
    const allocated = (cost * closing) / qty;
    leg.cost += allocated;
    leg.outValue += price * closing;
    leg.volume -= closing;
    leg.profit += units(d.profit);
    leg.swap += units(d.swap);
    if (!leg.volume) {
      closed.push(finish(account, leg, d));
      open.delete(id);
    }
    if (reversal) open.set(id, start(d, qty - closing, cost - allocated));
  }
  for (const p of snapshot.positions) {
    const leg = open.get(p.positionId);
    if (
      !leg ||
      leg.start.symbol !== p.symbol ||
      leg.volume !== units(p.volume) ||
      leg.side.replace('DEAL', 'POSITION') !== p.side
    )
      throw conflict();
    open.delete(p.positionId);
  }
  if (open.size) throw conflict();
  return closed;
}
export async function ledger(db: Db, ownerId: string, deviceId: string) {
  const devices = db.collection<Observer>('mt5_devices');
  const scope = { _id: deviceId, ownerId, verifier: { $ne: null } };
  const device = await devices.findOne(scope);
  const j = device?.journal;
  if (
    !device ||
    !j ||
    j.generation !== device.generation ||
    j.snapshot.through !== j.snapshot.total
  )
    throw conflict();
  const rows = await db
    .collection<Deal & { account: string }>('mt5_deals')
    .find({ account: j.key })
    .toArray();
  const trades = reconcile(j.key, rows, j.snapshot);
  if (
    !(await devices.findOne({
      ...scope,
      'journal.digest': j.digest,
      generation: device.generation,
    }))
  )
    throw conflict();
  return { trades, currency: j.snapshot.currency, received: j.received };
}
