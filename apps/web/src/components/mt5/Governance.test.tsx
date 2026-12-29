import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { governanceResponseSchema } from '@atc/shared';
import { GovernanceView } from './Governance';
it('renders persistent locks and explicit unverified daily P&L without claiming permission', () => {
  const data = governanceResponseSchema.parse({
    policy: 'ATC-GOVERNANCE/1',
    executionAllowed: false,
    localExecutorEnforced: false,
    dailyPnlVerified: false,
    pendingOrdersVerified: false,
    checkedAtUtc: '2026-12-29T12:00:00Z',
    locks: ['loss-streak'],
    blocks: ['calendar-unavailable', 'pending-orders-unverified'],
    evidence: null,
  });
  const html = renderToStaticMarkup(<GovernanceView data={data} />);
  expect(html).toContain('Consecutive loss limit');
  expect(html).toContain('Locked');
  expect(html).toContain('Economic calendar unverified');
  expect(html).toContain('Daily P&amp;L and local enforcement');
  expect(renderToStaticMarkup(<GovernanceView />)).toContain('Execution remains disabled');
});
