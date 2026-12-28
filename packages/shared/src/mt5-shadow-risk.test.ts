import { describe, it, expect } from 'vitest';
import { calculateShadowRisk, shadowRiskRequest, shadowRiskResponse } from './mt5-shadow-risk';
import type { Mt5Broker } from './mt5';
const broker: Mt5Broker = {
  baseCurrency: 'XAU',
  profitCurrency: 'USD',
  marginCurrency: 'USD',
  accountCurrency: 'USD',
  contractSize: '100',
  tickSize: '0.01',
  tickValueLoss: '1',
  tickValueProfit: '0.9',
  volumeMin: '0.01',
  volumeMax: '50',
  volumeStep: '0.01',
  stopsLevel: 10,
  freezeLevel: 5,
};
const basis = {
  broker,
  point: '0.01',
  bid: '3000.10',
  ask: '3000.35',
  accountCurrency: 'USD',
  balance: '1000',
  equity: '950',
  margin: '0',
  freeMargin: '950',
  positionCount: 0,
};
const request = {
  riskPct: '1',
  stopPrice: '2998.35',
  roundTripCostsPerLot: '7',
  adverseSlippageTicks: '2',
};
describe('account-bound shadow risk', () => {
  it('uses lower balance/equity, executable ask, costs once and floors risk exactly', () => {
    expect(calculateShadowRisk(basis, request)).toMatchObject({
      kind: 'estimate',
      capital: '950',
      budget: '9.5',
      minimumLoss: '2.09',
      lots: '0.04',
      loss: '8.36',
      entry: '3000.35',
      spreadTicks: '25',
    });
    expect(calculateShadowRisk({ ...basis, equity: '2000' }, request)).toMatchObject({
      capital: '1000',
      budget: '10',
    });
    expect(calculateShadowRisk({ ...basis, equity: '20', balance: '20' }, request)).toMatchObject({
      kind: 'rejected',
      budget: '0.2',
      minimumLoss: '2.09',
    });
  });
  it('preserves loss tick value in non-USD account currency and irregular broker step', () => {
    const eur = {
      ...basis,
      accountCurrency: 'EUR',
      broker: { ...broker, accountCurrency: 'EUR', tickValueLoss: '0.9' },
    };
    expect(calculateShadowRisk(eur, request)).toMatchObject({
      kind: 'estimate',
      accountCurrency: 'EUR',
      lots: '0.05',
      loss: '9.44',
    });
    expect(
      calculateShadowRisk(
        {
          ...basis,
          broker: { ...broker, volumeMin: '0.025', volumeStep: '0.025', volumeMax: '0.075' },
        },
        request,
      ),
    ).toMatchObject({ lots: '0.025', loss: '5.225' });
    expect(
      calculateShadowRisk({ ...basis, broker: { ...broker, volumeMax: '0.02' } }, request),
    ).toMatchObject({ lots: '0.02', loss: '4.18' });
  });
  it('enforces the bid-side stop, freeze, tick grid, spread and risk policy', () => {
    for (const stopPrice of ['3000.10', '3000.05', '2998.355', '3000.36'])
      expect(calculateShadowRisk(basis, { ...request, stopPrice })).toMatchObject({
        kind: 'unavailable',
        code: 'invalid-stop',
      });
    expect(
      calculateShadowRisk(
        { ...basis, broker: { ...broker, freezeLevel: 20 } },
        { ...request, stopPrice: '3000.00' },
      ),
    ).toMatchObject({ code: 'invalid-stop' });
    expect(calculateShadowRisk({ ...basis, ask: '3000.61' }, request)).toMatchObject({
      code: 'spread-limit',
    });
    for (const riskPct of ['1.00000001', '0', '-1', 'bad', '1e-3'])
      expect(shadowRiskRequest.safeParse({ ...request, riskPct }).success).toBe(false);
    expect(shadowRiskRequest.safeParse({ ...request, riskPct: '0.00000001' }).success).toBe(true);
  });
  it('rejects existing exposure, currency mismatch, missing specifications and invalid account values', () => {
    for (const patch of [
      { positionCount: 1 },
      { margin: '0.01' },
      { accountCurrency: 'EUR' },
      { broker: null },
      { equity: '0' },
      { freeMargin: '0' },
      { balance: '-10' },
    ])
      expect(calculateShadowRisk({ ...basis, ...patch }, request).kind).toBe('unavailable');
    expect(shadowRiskRequest.safeParse({ ...request, roundTripCostsPerLot: '' }).success).toBe(
      false,
    );
    expect(shadowRiskRequest.safeParse({ ...request, adverseSlippageTicks: '' }).success).toBe(
      false,
    );
    expect(shadowRiskRequest.safeParse({ ...request, equity: '100000' }).success).toBe(false);
  });
  it('never accepts an execution, margin or cost verification claim', () => {
    const response = {
      policy: 'ATC-SHADOW-RISK/1',
      side: 'long',
      executionAllowed: false,
      costsVerified: false,
      marginVerified: false,
      pendingOrdersVerified: false,
      dailyLossVerified: false,
      checkedAtUtc: '2026-12-28T12:00:00Z',
      quoteAtUtc: '2026-12-28T12:00:00Z',
      accountAtUtc: '2026-12-28T12:00:00Z',
      assumptions: request,
      result: calculateShadowRisk(basis, request),
    };
    expect(shadowRiskResponse.safeParse(response).success).toBe(true);
    expect(shadowRiskResponse.safeParse({ ...response, quoteAtUtc: null }).success).toBe(false);
    expect(
      shadowRiskResponse.safeParse({ ...response, accountAtUtc: '2026-12-28T11:58:00Z' }).success,
    ).toBe(false);
    for (const field of [
      'executionAllowed',
      'costsVerified',
      'marginVerified',
      'pendingOrdersVerified',
      'dailyLossVerified',
    ])
      expect(shadowRiskResponse.safeParse({ ...response, [field]: true }).success).toBe(false);
  });
});
