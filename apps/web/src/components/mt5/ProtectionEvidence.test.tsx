import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { protectionEvidenceSchema } from '@atc/shared';
import { ProtectionView } from './ProtectionEvidence';

const data = protectionEvidenceSchema.parse({
  schema: 'ATC-PROTECTION/1',
  executionAllowed: false,
  brokerProtectionVerified: false,
  pendingOrdersVerified: false,
  shadowReconciled: false,
  checkedAtUtc: '2026-12-29T12:00:00.000Z',
  evidence: {
    kind: 'reported',
    observedAtUtc: '2026-12-29T11:59:55.000Z',
    positionCount: 0,
    reservedMargin: false,
  },
});
it('renders reported exposure, never a protection approval', () => {
  const html = renderToStaticMarkup(<ProtectionView fresh data={data} />);
  expect(html).toContain('None reported');
  expect(html).toContain('Unverified');
  expect(html).toContain('Execution stays disabled');
  expect(renderToStaticMarkup(<ProtectionView fresh={false} data={data} />)).not.toContain(
    'None reported',
  );
});
it('rejects forged broker protection, pending-order or reconciliation claims', () => {
  for (const key of [
    'executionAllowed',
    'brokerProtectionVerified',
    'pendingOrdersVerified',
    'shadowReconciled',
  ]) {
    expect(protectionEvidenceSchema.safeParse({ ...data, [key]: true }).success).toBe(false);
  }
});
