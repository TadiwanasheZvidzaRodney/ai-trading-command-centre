import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { shadowRiskResponse } from '@atc/shared';
import { RiskOutcome, ShadowRisk } from './ShadowRisk';
const response = shadowRiskResponse.parse({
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
  assumptions: {
    riskPct: '1',
    stopPrice: '2998.35',
    roundTripCostsPerLot: '7',
    adverseSlippageTicks: '2',
  },
  result: {
    kind: 'estimate',
    accountCurrency: 'EUR',
    capital: '1000',
    freeMargin: '1000',
    entry: '3000.35',
    stop: '2998.35',
    spreadTicks: '25',
    budget: '10',
    minimumLoss: '2.09',
    lots: '0.04',
    loss: '8.36',
  },
});
describe('shadow risk preview', () => {
  it('renders blank, explicit assumptions and disables unavailable calculation', () => {
    const html = renderToStaticMarkup(<ShadowRisk deviceId="test" deviceFresh={false} />);
    expect(html).toContain('Broker-aware shadow risk preview');
    expect(html).toContain('Execution disabled');
    expect(html).toContain('Waiting for a fresh Observer quote');
    expect(html).toMatch(/disabled=""[^>]*>Calculate hypothetical size/);
  });
  it('never renders a size as executable or verified and hides expired figures', () => {
    const html = renderToStaticMarkup(<RiskOutcome response={response} current />);
    expect(html).toContain('0.04 lots');
    expect(html).toContain('8.36 EUR');
    expect(html).toContain('Not qualified');
    expect(html).toContain('not verified');
    expect(renderToStaticMarkup(<RiskOutcome response={response} current={false} />)).not.toContain(
      '0.04 lots',
    );
  });
  it('explicitly rejects minimum-lot budget violations', () => {
    if (response.result.kind !== 'estimate') throw Error('fixture');
    const details = { ...response.result, lots: undefined, loss: undefined };
    const rejected = shadowRiskResponse.parse({
      ...response,
      result: JSON.parse(JSON.stringify({ ...details, kind: 'rejected' })),
    });
    expect(renderToStaticMarkup(<RiskOutcome response={rejected} current />)).toContain(
      'minimum lot exceeds the loss budget',
    );
  });
});
