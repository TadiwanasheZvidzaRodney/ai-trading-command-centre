import { describe, expect, it } from 'vitest';
import { ProviderHealthTracker } from './health.js';

describe('provider health tracker', () => {
  it('starts configured providers as degraded until the first sample', () => {
    const tracker = new ProviderHealthTracker();
    tracker.register({
      providerId: 'quote',
      displayName: 'Quote provider',
      category: 'market-data',
      selected: true,
      configured: true,
      quality: 'reference',
    });
    expect(tracker.get('quote')).toMatchObject({
      status: 'degraded',
      selected: true,
      configured: true,
      hasSuccessfulData: false,
      lastSuccessAt: null,
    });
  });

  it('marks unconfigured providers explicitly', () => {
    const tracker = new ProviderHealthTracker();
    tracker.register({
      providerId: 'optional',
      displayName: 'Optional provider',
      category: 'market-data',
      selected: true,
      configured: false,
      quality: 'reference',
    });
    expect(tracker.get('optional')).toMatchObject({
      status: 'not_configured',
      selected: true,
      configured: false,
      hasSuccessfulData: false,
    });
    expect(tracker.get('optional')?.message).toContain('not configured');
  });

  it('records success and failure while redacting credentials', () => {
    const tracker = new ProviderHealthTracker({
      now: () => new Date('2026-10-27T12:00:00.000Z'),
    });
    tracker.register({
      providerId: 'quote',
      displayName: 'Quote provider',
      category: 'market-data',
      selected: true,
      configured: true,
      quality: 'reference',
    });
    tracker.recordSuccess('quote', 42.4);
    expect(tracker.get('quote')).toMatchObject({
      status: 'ok',
      selected: true,
      configured: true,
      hasSuccessfulData: true,
      latencyMs: 42,
      lastSuccessAt: '2026-10-27T12:00:00.000Z',
    });

    tracker.recordFailure(
      'quote',
      new Error(
        'request failed: https://provider.test/data?api_key=secret&key=secret ' +
          'X-API-Key: secret accountId=secret Bearer abc.def',
      ),
      12,
    );
    const health = tracker.get('quote');
    expect(health).toMatchObject({
      status: 'error',
      selected: true,
      configured: true,
      hasSuccessfulData: true,
      lastSuccessAt: '2026-10-27T12:00:00.000Z',
    });
    expect(health?.lastError).not.toContain('secret');
    expect(health?.lastError).not.toContain('abc.def');
    expect(health?.lastError).toContain('Provider request failed');
    expect(health?.message).not.toContain('secret');
  });
});
