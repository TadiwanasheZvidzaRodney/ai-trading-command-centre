import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mt5ObservationSchema, mt5SnapshotSchema, mt5SpreadPoints } from './mt5';

const raw = readFileSync(
  new URL('../../../mt5/Fixtures/observation.json', import.meta.url),
  'utf8',
);
const example = JSON.parse(raw);
const parse = (data: unknown) => mt5ObservationSchema.safeParse(data).success;
const quote = (patch: Record<string, unknown>) => ({
  ...example,
  tick: { ...example.tick, ...patch },
});

describe('MT5 Observer v1', () => {
  it('keeps the raw broker symbol and price precision', () => {
    const data = mt5ObservationSchema.parse(example);
    expect(data.symbol).toBe('XAUUSD.a');
    expect(mt5SpreadPoints(data)).toBe('25');
    const three = {
      ...quote({ bid: '3000.101', ask: '3000.125', utcOffsetMinutes: null }),
      digits: 3,
      point: '0.001',
    };
    expect(mt5SpreadPoints(mt5ObservationSchema.parse(three))).toBe('24');
  });
  it('accepts heartbeats and preserves old timestamps for freshness checks', () => {
    for (const terminalConnected of [true, false]) {
      expect(
        mt5SpreadPoints(
          mt5ObservationSchema.parse({ ...example, tick: undefined, terminalConnected }),
        ),
      ).toBeNull();
    }
    expect(parse(quote({ brokerTimeRaw: '2020-01-01T00:00:00.000' }))).toBe(true);
  });
  it.each([
    { accountMode: 'real' },
    { login: 123 },
    { version: 2 },
    { terminalConnected: false },
    { digits: 9 },
    { symbol: 'XAU"USD' },
    { point: '0.10' },
    { observedAtUtc: '2026-12-22T08:15:03' },
    quote({ bid: '0.00' }),
    quote({ ask: '3000.09' }),
    quote({ ask: '3000.9' }),
    quote({ bid: 'NaN' }),
    quote({ bid: 3 }),
    quote({ ask: '1e8' }),
    quote({ utcOffsetMinutes: 900 }),
    quote({ brokerTimeRaw: '2026-02-30T08:00:00.000' }),
    quote({ password: 'bad' }),
  ])('rejects unsafe observation %#', (patch) =>
    expect(parse({ ...example, ...patch })).toBe(false),
  );
  it('checks transport fields separately and preserves quote constraints', () => {
    const envelope = { streamId: 'test-01', generation: 1, sequence: 1 };
    expect(mt5SnapshotSchema.safeParse(example).success).toBe(false);
    expect(mt5SnapshotSchema.safeParse({ ...example, ...envelope }).success).toBe(true);
    expect(mt5SnapshotSchema.safeParse({ ...example, ...envelope, sequence: 0 }).success).toBe(
      false,
    );
    expect(mt5SnapshotSchema.safeParse({ ...quote({ ask: '1.00' }), ...envelope }).success).toBe(
      false,
    );
  });
  it('keeps the local EA dependency-free and without order or network calls', () => {
    const source = readFileSync(
      new URL('../../../mt5/Experts/ATC_Observer.mq5', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(
      /#\s*(include|import)|\b(OrderSend(Async)?|CTrade|WebRequest|Socket\w+|SendMail|SendNotification)\b/i,
    );
    expect(source).toContain('ACCOUNT_TRADE_MODE_DEMO');
    expect(source).toContain('EventKillTimer()');
  });
});
