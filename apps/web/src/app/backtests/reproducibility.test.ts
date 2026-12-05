import { describe, expect, it } from 'vitest';
import { reproducibilityDisclosure } from './reproducibility';

describe('backtest reproducibility disclosure', () => {
  it('does not infer reproducibility from retained candles or their dataset digest', () => {
    const reason =
      'Strategy implementation and dependency digest is unavailable; reproducibility is not verified.';
    const run = {
      dataset: { version: 1, digest: 'candle-dataset-sha256' },
      reproducibility: { verified: false, reason },
    };
    expect(reproducibilityDisclosure(run.reproducibility)).toEqual({
      status: 'unverified',
      detail: reason,
    });
  });

  it('does not infer reproducibility when older runs omit the status', () => {
    expect(reproducibilityDisclosure()).toMatchObject({
      status: 'unknown',
      detail: expect.stringContaining('Do not assume'),
    });
  });

  it('reports an explicitly verified API status without claiming that the UI can replay it', () => {
    expect(reproducibilityDisclosure({ verified: true })).toEqual({
      status: 'verified',
      detail: 'The API marks reproducibility as verified for this run.',
    });
  });
});
