import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { qualificationBundleSchema } from '@atc/shared';
import { QualificationView } from './Qualification';
const digest = 'a'.repeat(64);
const sample = {
  schema: 'ATC-QUALIFICATION/1',
  collectedAtUtc: '2026-12-29T12:00:00Z',
  origin: 'local-unattested',
  readiness: 'not-qualified',
  executionAllowed: false,
  historical: {
    archiveHash: digest,
    benchmarkHash: digest,
    sourceHashesMatched: true,
    chunks: 18,
    declaredDays: 180,
    observedSpanDays: 177.9,
    ticks: 58037588,
    mode: 'exploratory',
    evidenceIndependent: false,
    screening: { breakout: 'not-qualified', retest: 'not-qualified', breakout20: 'not-qualified' },
  },
  forward: {
    registrationDigest: digest,
    registeredAtUtc: '2026-12-28T14:49:31Z',
    startUtc: '2026-12-28T22:00:00Z',
    endUtc: '2027-01-27T22:00:00Z',
    state: 'pending',
    independentlyTimestamped: false,
  },
  broker: null,
  shadow: null,
};
it('shows archive and forward facts, never qualifying from local evidence', () => {
  const data = qualificationBundleSchema.parse(sample);
  const html = renderToStaticMarkup(<QualificationView bundle={data} />);
  expect(html).toContain('180 declared days');
  expect(html).toContain('Pending at collection');
  expect(html).toContain('Not qualified');
  expect(html).toContain('Missing');
  expect(html).toContain('Execution disabled');
});
it('rejects forged authority, independent certification and incorrect intervals', () => {
  for (const bad of [
    { ...sample, executionAllowed: true },
    { ...sample, readiness: 'qualified' },
    { ...sample, forward: { ...sample.forward, endUtc: '2027-01-28T22:00:00Z' } },
    { ...sample, historical: { ...sample.historical, evidenceIndependent: true } },
    { ...sample, accountLogin: 123 },
  ])
    expect(qualificationBundleSchema.safeParse(bad).success).toBe(false);
});
