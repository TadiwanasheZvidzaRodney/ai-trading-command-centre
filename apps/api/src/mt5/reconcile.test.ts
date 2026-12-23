import { it, expect } from 'vitest';
import { reconcile, type Deal } from './reconcile.js';
const amount = (n: number) => n.toFixed(8);
const deal = (n: number, v: number, entry: Deal['entry'], positionId = '1'): Deal => ({
  ticket: String(n),
  order: '0',
  positionId,
  symbol: 'XAUUSD',
  brokerTimeMs: n,
  type: v > 0 ? 'DEAL_TYPE_BUY' : 'DEAL_TYPE_SELL',
  entry,
  volume: amount(Math.abs(v)),
  price: amount(2000 + n),
  profit: amount(entry === 'DEAL_ENTRY_IN' ? 0 : 10),
  commission: amount(-1),
  fee: amount(0),
  swap: amount(0),
});
const snapshot = (total: number) => ({
  through: total,
  total,
  positions: [],
  balance: '0',
  equity: '0',
  freeMargin: '0',
  margin: '0',
  currency: 'USD',
  mode: 'ACCOUNT_MARGIN_MODE_RETAIL_NETTING' as const,
  observedAtUtc: '',
});
const a = deal(1, 0.1, 'DEAL_ENTRY_IN'),
  b = deal(2, -0.03, 'DEAL_ENTRY_OUT'),
  c = deal(3, -0.07, 'DEAL_ENTRY_OUT');
it('counts one position across partial fills, duplicates and unordered delivery', () => {
  const result = reconcile('a', [c, b, a, b], snapshot(3));
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ net: amount(17), exit: amount(2002.7), volume: amount(0.1) });
  expect(reconcile('a', [a, b, c], snapshot(3))).toEqual(result);
  expect(reconcile('b', [a, b, c], snapshot(3))[0]?.id).not.toBe(result[0]?.id);
});
it('splits a reversal at zero without duplicating commission', () => {
  const rows = reconcile(
    'a',
    [a, deal(2, -0.2, 'DEAL_ENTRY_INOUT'), deal(3, 0.1, 'DEAL_ENTRY_OUT')],
    snapshot(3),
  );
  expect(rows.map((t) => t.net)).toEqual([amount(8.5), amount(8.5)]);
  expect(rows[0]?.id).not.toBe(rows[1]?.id);
});
it('keeps hedges distinct and volume weights scale-ins', () => {
  const rows = reconcile(
    'a',
    [
      a,
      deal(2, -0.2, 'DEAL_ENTRY_IN', '2'),
      deal(3, 0.1, 'DEAL_ENTRY_IN'),
      deal(4, -0.2, 'DEAL_ENTRY_OUT_BY'),
      deal(5, 0.2, 'DEAL_ENTRY_OUT_BY', '2'),
    ],
    snapshot(5),
  );
  expect(rows.map((t) => t.entry)).toEqual([amount(2002), amount(2002)]);
});
it('withholds incomplete, orphan and unmatched snapshots', () => {
  for (const rows of [[a], [b], [a, c]])
    expect(() => reconcile('a', rows, snapshot(rows.length))).toThrow();
  expect(() => reconcile('a', [a, b, c], snapshot(4))).toThrow();
});
