import { describe, expect, it } from 'vitest';
import { mt5ObservationSchema, type Mt5Broker } from './mt5';
import { previewDemoRisk } from './mt5-risk';

const broker: Mt5Broker = {
  accountCurrency: 'USD',
  profitCurrency: 'USD',
  baseCurrency: 'XAU',
  marginCurrency: 'USD',
  tickSize: '0.01',
  tickValueLoss: '1',
  tickValueProfit: '0.9',
  volumeMin: '0.01',
  volumeStep: '0.01',
  volumeMax: '50',
  contractSize: '100',
  stopsLevel: 10,
  freezeLevel: 5,
};
const basis = { fresh: true, broker, bid: '3000.10', ask: '3000.35', point: '0.01' };
const form = {
  equity: '20',
  riskPct: '1',
  distance: '2',
  commissionPerLot: '0',
  slippageTicks: '0',
};
const observation = {
  version: 1,
  eaVersion: '0.3.0',
  accountMode: 'demo',
  observedAtUtc: '2026-12-22T10:00:00Z',
  terminalConnected: true,
  symbol: 'XAUUSD.a',
  digits: 2,
  point: '0.01',
  tick: {
    bid: basis.bid,
    ask: basis.ask,
    brokerTimeRaw: '2026-12-22T12:00:00.000',
    utcOffsetMinutes: 120,
  },
};

describe('MT5 broker sizing', () => {
  it('rejects a minimum lot over budget without rounding up', () => {
    expect(previewDemoRisk(basis, form)).toEqual({
      kind: 'rejected',
      budget: '0.2',
      minimumLoss: '2',
      currency: 'USD',
    });
  });
  it('uses loss tick value, floors volume and incorporates costs exactly once', () => {
    const plan = { ...form, equity: '400' };
    expect(previewDemoRisk(basis, plan)).toMatchObject({ lots: '0.02', loss: '4' });
    expect(
      previewDemoRisk(basis, { ...plan, commissionPerLot: '7', slippageTicks: '2' }),
    ).toMatchObject({ lots: '0.01', loss: '2.09' });
    expect(previewDemoRisk(basis, { ...plan, equity: '399.99999999' })).toMatchObject({
      lots: '0.01',
    });
  });
  it('respects the contract cap and nonstandard step', () => {
    const custom = {
      ...basis,
      broker: {
        ...broker,
        volumeMin: '0.025',
        volumeStep: '0.025',
        volumeMax: '0.075',
        accountCurrency: 'EUR',
      },
    };
    expect(previewDemoRisk(custom, { ...form, equity: '1499' })).toMatchObject({
      lots: '0.05',
      currency: 'EUR',
    });
    expect(previewDemoRisk(custom, { ...form, equity: '100000' })).toMatchObject({ lots: '0.075' });
  });
  it('uses the opposite price for stops and distinguishes ticks from points', () => {
    expect(previewDemoRisk(basis, { ...form, distance: '0.34' }).kind).toBe('unavailable');
    expect(previewDemoRisk(basis, { ...form, distance: '0.35' }).kind).toBe('rejected');
    const custom = { ...basis, broker: { ...broker, tickSize: '0.05', tickValueLoss: '5' } };
    expect(previewDemoRisk(custom, { ...form, distance: '0.36' }).kind).toBe('unavailable');
    expect(previewDemoRisk(custom, form)).toMatchObject({ minimumLoss: '2' });
  });
  it('does not size cached, malformed or absent data', () => {
    for (const b of [
      { ...basis, fresh: false },
      { ...basis, broker: null },
      { ...basis, bid: 'NaN' },
      { ...basis, ask: '1' },
    ])
      expect(previewDemoRisk(b, form).kind).toBe('unavailable');
    for (const patch of [
      { riskPct: '101' },
      { distance: '0' },
      { equity: '1e3' },
      { slippageTicks: '0.5' },
      { commissionPerLot: '-1' },
    ])
      expect(previewDemoRisk(basis, { ...form, ...patch }).kind).toBe('unavailable');
  });
  it('supports legacy quotes and rejects inconsistent specifications', () => {
    expect(mt5ObservationSchema.safeParse(observation).success).toBe(true);
    expect(mt5ObservationSchema.safeParse({ ...observation, broker }).success).toBe(true);
    expect(
      mt5ObservationSchema.safeParse({ ...observation, broker, tick: undefined }).success,
    ).toBe(false);
    for (const patch of [
      { tickSize: '0.004' },
      { tickSize: '0.02' },
      { tickValueLoss: '0' },
      { volumeMin: '0.015' },
      { volumeMax: '0.001' },
      { volumeStep: 'bad' },
      { profitCurrency: 'EUR' },
      { accountCurrency: 'USD"' },
      { freezeLevel: -1 },
      { login: 123 },
    ]) {
      expect(
        mt5ObservationSchema.safeParse({ ...observation, broker: { ...broker, ...patch } }).success,
      ).toBe(false);
    }
  });
});
