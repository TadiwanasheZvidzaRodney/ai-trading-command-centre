import { describe, expect, it } from 'vitest';
import { governanceResponseSchema } from '@atc/shared';
import {
  advanceGovernance,
  catDay,
  inResearchSession,
  lossEvidence,
  governanceNotices,
} from './governance-model.js';

const time = Date.parse('2026-12-29T09:00:00Z');
const sample = (equity: string, observed = time, digest = 'a'.repeat(64)) => ({
  currency: 'USD',
  equity,
  observed,
  digest,
});
const id = (n: string) => n.repeat(64);
describe('shadow governance drills', () => {
  it('uses exact threshold arithmetic and maintains locks through recovery and the next CAT day', () => {
    const first = advanceGovernance(null, sample('100.00000000'), null);
    const below = advanceGovernance(first.state, sample('98.00000001', time + 1000, id('b')), null);
    expect(below.state.locks).toEqual([]);
    const breach = advanceGovernance(
      below.state,
      sample('98.00000000', time + 2000, id('c')),
      null,
    );
    expect(breach.state.locks).toEqual(['daily-observed-loss']);
    expect(breach.dailyObservedLossPct).toBe('2.00');
    const drawdown = advanceGovernance(
      breach.state,
      sample('95.00000000', time + 3000, id('d')),
      null,
    );
    expect(drawdown.state.locks).toEqual(['daily-observed-loss', 'observed-drawdown']);
    const recovered = advanceGovernance(
      drawdown.state,
      sample('110.00000000', time + 86400000, id('e')),
      null,
    );
    expect(recovered.state.locks).toEqual(drawdown.state.locks);
    expect(recovered.dailyObservedLossPct).toBe('0.00');
    expect(recovered.state.peak).toBe('110.00000000');
  });
  it('latches nonpositive equity without dividing by zero', () => {
    const r = advanceGovernance(null, sample('0.00000000'), null);
    expect(r.state.locks).toContain('equity-depleted');
    expect(r.dailyObservedLossPct).toBeNull();
    expect(r.observedDrawdownPct).toBeNull();
  });
  it('uses complete reconciled closed losses and never counts a zero as a loss', () => {
    const loss = lossEvidence(['a', 'b', 'c'].map((x) => ({ id: id(x), net: '-1.00000000' })));
    expect(loss.consecutive).toBe(3);
    const first = advanceGovernance(null, sample('100.00000000'), loss);
    expect(first.state.locks).toContain('loss-streak');
    expect(first.state.cooldownUntilUtc).toBe(new Date(time + 1800000).toISOString());
    const repeated = advanceGovernance(
      first.state,
      sample('100.00000000', time + 1000, id('b')),
      loss,
    );
    expect(repeated.state.cooldownUntilUtc).toBe(first.state.cooldownUntilUtc);
    const mixed = lossEvidence([
      { id: id('a'), net: '-1.00000000' },
      { id: id('b'), net: '0.00000000' },
    ]);
    expect(mixed).toEqual({ consecutive: 0, latestLossId: id('a') });
    const shifted = advanceGovernance(
      repeated.state,
      sample('100.00000000', time + 2000, id('c')),
      mixed,
    );
    expect(shifted.state.locks).toContain('loss-streak');
  });
  it('fails closed on conflicting timestamps, currency and malformed amounts', () => {
    const first = advanceGovernance(null, sample('100.00000000'), null);
    expect(() => advanceGovernance(first.state, sample('99.00000000', time - 1), null)).toThrow();
    expect(() =>
      advanceGovernance(first.state, sample('99.00000000', time, id('b')), null),
    ).toThrow();
    expect(() =>
      advanceGovernance(first.state, { ...sample('100.00000000'), currency: 'EUR' }, null),
    ).toThrow();
    expect(() => advanceGovernance(null, sample('NaN'), null)).toThrow();
  });
  it('uses CAT date and DST-aware session boundaries', () => {
    expect(catDay(Date.parse('2026-12-29T22:00:00Z'))).toBe('2026-12-30');
    expect(inResearchSession(Date.parse('2026-12-29T08:00:00Z'))).toBe(true);
    expect(inResearchSession(Date.parse('2026-12-29T07:59:59Z'))).toBe(false);
    expect(inResearchSession(Date.parse('2026-07-07T07:00:00Z'))).toBe(true);
    expect(inResearchSession(Date.parse('2026-07-07T12:00:00Z'))).toBe(true);
    expect(inResearchSession(Date.parse('2026-07-11T08:00:00Z'))).toBe(false);
  });
  it('never accepts a forged enforcement or execution claim', () => {
    const response = {
      policy: 'ATC-GOVERNANCE/1',
      executionAllowed: false,
      localExecutorEnforced: false,
      dailyPnlVerified: false,
      pendingOrdersVerified: false,
      checkedAtUtc: new Date(time).toISOString(),
      locks: [],
      blocks: [],
      evidence: null,
    };
    expect(governanceResponseSchema.safeParse(response).success).toBe(true);
    for (const k of [
      'executionAllowed',
      'localExecutorEnforced',
      'dailyPnlVerified',
      'pendingOrdersVerified',
    ])
      expect(governanceResponseSchema.safeParse({ ...response, [k]: true }).success).toBe(false);
  });
});

it('produces stable deduplicated notification keys and no noise from ordinary blocks', () => {
  const result = governanceResponseSchema.parse({
    policy: 'ATC-GOVERNANCE/1',
    executionAllowed: false,
    localExecutorEnforced: false,
    dailyPnlVerified: false,
    pendingOrdersVerified: false,
    checkedAtUtc: new Date(time).toISOString(),
    locks: ['loss-streak'],
    blocks: ['pending-orders-unverified', 'calendar-unavailable', 'cooldown'],
    evidence: {
      currency: 'USD',
      observedAtUtc: new Date(time).toISOString(),
      firstObservedUtc: new Date(time).toISOString(),
      dailyObservedLossPct: '0.00',
      observedDrawdownPct: '0.00',
      consecutiveLosses: 3,
      cooldownUntilUtc: new Date(time + 1800000).toISOString(),
      positionCount: 0,
      reservedMargin: false,
    },
  });
  const first = governanceNotices('demo', result);
  expect(first).toHaveLength(2);
  expect(
    governanceNotices('demo', { ...result, checkedAtUtc: new Date(time + 1000).toISOString() }),
  ).toEqual(first);
  expect(
    governanceNotices('demo', { ...result, locks: [], blocks: ['pending-orders-unverified'] }),
  ).toEqual([]);
});
