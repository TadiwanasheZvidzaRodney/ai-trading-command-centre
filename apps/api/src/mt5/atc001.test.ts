import { describe, it, expect, vi } from 'vitest';
import type { Db } from 'mongodb';
import type { CalendarFeed } from '@atc/shared';
import { scan, stats, outcome, newsGate, type Audit } from './atc001.js';
import { Scanner, alertId } from './scanner.js';
import type { ObserverService } from './service.js';

const start = Date.UTC(2026, 11, 21, 10) / 1000;
function fixture() {
  const prices = [
    ...Array<number>(130).fill(95),
    97,
    99,
    97,
    95,
    93,
    92,
    91,
    90,
    91,
    92,
    93,
    95,
    97,
    99,
    98,
    97,
    101,
    102,
  ];
  return prices.map((p, i) => ({
    time: start + i * 300,
    open: p,
    high: p + 1,
    low: i === prices.length - 1 ? 100 : p - 1,
    close: p,
  }));
}
const bars = fixture();
const b = bars.at(-2)!;
const now = b.time + 300;
const feed = {
  weekStart: '2026-12-20T00:00:00Z',
  weekEnd: '2026-12-27T00:00:00Z',
  fetchedAt: new Date(now * 1000).toISOString(),
  events: [
    { scheduledAt: new Date((now + 7200) * 1000).toISOString(), currency: 'USD', impact: 'high' },
  ],
  skippedCount: 0,
  error: null,
} as CalendarFeed;
const setups = (data: typeof bars) =>
  scan(data).filter((s) => s.kind !== 'breakout20' && s.reason === 'setup');
describe('ATC-001', () => {
  it('matches rolling online windows and replay without backdating either signal', () => {
    const replay = setups(bars);
    expect(replay.map((s) => [s.kind, s.time])).toEqual([
      ['breakout', now],
      ['retest', now + 300],
    ]);
    expect(replay[0]).toMatchObject({ confirmed: now - 300, context: 'unclear', band: '33–50%' });
    const rolling = bars.flatMap((x, i) =>
      setups(bars.slice(Math.max(0, i - 120), i + 1)).filter((s) => s.time === x.time + 300),
    );
    expect(rolling).toEqual(replay);
  });
  it('rejects deep handles and discontinuities, records missed retests', () => {
    const deep = structuredClone(bars);
    deep.at(-3)!.low = 90;
    expect(scan(deep).some((s) => s.reason === 'handle too deep')).toBe(true);
    expect(setups(bars.filter((_, i) => i !== 137))).toHaveLength(0);
    const missed = [
      ...bars.slice(0, -1),
      ...Array.from({ length: 6 }, (_, i) => ({ ...b, time: now + i * 300, low: 101 })),
    ];
    expect(scan(missed).some((s) => s.reason === 'missed retest')).toBe(true);
  });
  it('requires fresh and complete coverage and enforces both sides of USD events', () => {
    for (const f of [
      null,
      { ...feed, skippedCount: 1 },
      { ...feed, error: 'expired' },
      { ...feed, events: [] },
    ])
      expect(newsGate(f, now, 30)(now)).toBe('calendar unavailable');
    expect(newsGate(feed, now + 3601, 30)(now)).toBe('calendar unavailable');
    const gate = newsGate(feed, now, 30);
    expect(gate(now)).toBeNull();
    expect(gate(now + 5400)).toBe('USD news blackout');
    expect(gate(now + 9000)).toBe('USD news blackout');
    expect(gate(start - 604800)).toBe('calendar unavailable');
  });
  it('charges costs once, excludes ambiguous candles and reports drawdown', () => {
    const setup = setups(bars)[0]!;
    const data = Array.from({ length: 48 }, (_, i) => ({
      ...b,
      open: 101,
      close: 102,
      high: 103,
      low: 100,
      time: now + 300 * i,
    }));
    expect(outcome(data, setup, 1, 0.5).r).toBeCloseTo(0.5 / 6.5);
    expect(outcome([{ ...data[0]!, low: 90, high: 130 }], setup, 1, 0)).toEqual({
      result: 'needs ticks',
      r: null,
    });
    expect(stats([2, null, -1, -1, 2])).toEqual({
      count: 4,
      expectancy: 0.5,
      drawdown: 2,
      longest: 2,
    });
  });
  it('stores one alert across retries, isolates devices and never emits from replay', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now * 1000);
    try {
      const rows = bars
        .slice(0, -1)
        .reverse()
        .map((x) => ({ ...x, openUtc: x.time, basis: 'bid', digits: 2, revision: 1 }));
      const alerts = new Map<string, unknown>();
      const cursor = {
        sort: () => cursor,
        limit: (n: number) => ({ toArray: async () => rows.slice(0, n) }),
      };
      const db = {
        collection: (name: string) => ({
          find: () => cursor,
          updateOne: async (q: { _id: string }, op: { $setOnInsert: { setup: Audit } }) => {
            if (name === 'mt5_setup_alerts') alerts.set(q._id, op.$setOnInsert.setup);
          },
        }),
      } as unknown as Db;
      const status = {
        history: { M5: { through: b.time, basis: 'bid', revision: 1 } },
        symbol: 'XAUUSD',
        state: 'connected',
        quoteState: 'fresh',
        quote: { spreadPoints: '10', point: '0.01' },
        broker: { tickSize: '0.01' },
      };
      const reader = { read: async () => status } as unknown as ObserverService;
      const scanner = new Scanner(db, reader, { getCalendar: async () => feed }, 30);
      const replay = await scanner.run('alice', 'one', false);
      expect(replay?.holdout).toBe(29);
      expect(alerts.size).toBe(0);
      await scanner.run('alice', 'one', true);
      await scanner.run('alice', 'one', true);
      expect([...alerts.keys()]).toEqual([alertId('alice', 'one', setups(bars)[0]!)]);
      expect(alertId('alice', 'two', setups(bars)[0]!)).not.toBe([...alerts.keys()][0]);
      status.quoteState = 'stale';
      await scanner.run('alice', 'two', true);
      expect(alerts.size).toBe(1);
      status.state = 'offline';
      await expect(scanner.run('alice', 'one', false)).rejects.toThrow();
    } finally {
      clock.mockRestore();
    }
  });
});
