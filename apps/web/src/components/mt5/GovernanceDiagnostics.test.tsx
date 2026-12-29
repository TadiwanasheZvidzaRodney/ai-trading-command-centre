import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { governanceDiagnosticsSchema } from '@atc/shared';
import { GovernanceDiagnosticsView, compareGovernanceSamples } from './GovernanceDiagnostics';
const sample = {
  schema: 'ATC-GOVERNANCE-DIAGNOSTICS/1',
  checkedAtUtc: '2026-12-29T12:00:00Z',
  readOnly: true,
  executionAllowed: false,
  observer: {
    fresh: true,
    heartbeatAgeMs: 2000,
    currentJournal: true,
    journalAgeMs: 5000,
    ledgerDocuments: 0,
    ledgerComplete: true,
    positionCount: 0,
    duplicatePositionTickets: 0,
    reservedMargin: false,
  },
  governance: {
    record: 'missing',
    accountUniqueIndex: 'missing',
    revision: null,
    observedAtUtc: null,
    firstObservedUtc: null,
    sampleAgeMs: null,
    locks: [],
    cooldownUntilUtc: null,
  },
  notifications: {
    scopedExpected: 0,
    matchingNotices: 0,
    pushTargets: 1,
    matchingReceipts: 0,
    acceptedReceipts: 0,
    attemptCapRespected: null,
    status: 'unexercised',
  },
  brokerProtectionVerified: false,
  localEnforcementVerified: false,
  dailyPnlVerified: false,
};
it('distinguishes absent governance and unexercised delivery from evidence', () => {
  const html = renderToStaticMarkup(
    <GovernanceDiagnosticsView data={governanceDiagnosticsSchema.parse(sample)} />,
  );
  expect(html).toContain('missing');
  expect(html).toContain('unexercised');
  expect(html).toContain('Unverified');
  expect(html).toContain('Provider acceptance is not handset receipt');
});
it('rejects execution claims and leaked identifiers', () => {
  for (const x of [
    { ...sample, executionAllowed: true },
    { ...sample, readOnly: false },
    { ...sample, accountKey: 'secret' },
    { ...sample, brokerProtectionVerified: true },
  ])
    expect(governanceDiagnosticsSchema.safeParse(x).success).toBe(false);
});

it('does not treat absent locks as a successful persistence drill', () => {
  const first = governanceDiagnosticsSchema.parse(sample);
  const next = governanceDiagnosticsSchema.parse({
    ...sample,
    checkedAtUtc: '2026-12-29T12:01:00Z',
  });
  expect(compareGovernanceSamples(first, next)).toEqual({
    revisionAdvanced: null,
    observedSampleAdvanced: null,
    existingLocksPreserved: null,
  });
});
