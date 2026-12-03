import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseReplayCosts, ReplayResults, requestReplay, ScenarioEvaluation } from './ScenarioEvaluation';

const split = { scenarios: 0, evaluated: 0, wins: 0, losses: 0, breakeven: 0, netPnl: 0 };
const result = {
  source: { provider: 'fixture', quality: 'reference', fetchedAt: null },
  assumptions: {
    holdingPeriodBars: 1 as const, positionSizeLots: 1 as const, spreadPips: 0.75,
    slippagePipsPerFill: 1, commissionPerLotPerSideUsd: 2,
  },
  summary: {
    status: 'insufficient-evidence' as const, warning: 'Fixture warning.',
    storedRecords: 3, directionalSignals: 2, nonDirectionalRecords: 1, evaluated: 1,
    coveragePopulation: 2, minimumOutOfSampleSamples: 30, coverage: 'partial' as const,
    failures: { missing_candles: 1 },
    splits: { development: { ...split, scenarios: 2, evaluated: 1, losses: 1, netPnl: -1 }, validation: split, outOfSample: split },
  },
};

afterEach(() => vi.unstubAllGlobals());

describe('Copilot scenario replay', () => {
  it('starts with three empty labeled inputs, a manual action and no request', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const html = renderToStaticMarkup(createElement(ScenarioEvaluation, { instrument: 'EUR/USD', timeframe: '4h' }));
    expect(html.match(/value=""/g)).toHaveLength(3);
    expect(html).toContain('Run descriptive replay');
    expect(html).toContain('not actual trades');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('requires explicit finite nonnegative costs and accepts explicitly entered zero', () => {
    expect(parseReplayCosts({ spreadPips: '', slippagePips: '0', commissionPerLot: '0' })).toBeNull();
    for (const spreadPips of [' ', '-1', 'Infinity', '0x10', '1001']) {
      expect(parseReplayCosts({ spreadPips, slippagePips: '0', commissionPerLot: '0' })).toBeNull();
    }
    expect(parseReplayCosts({ spreadPips: '0.75', slippagePips: '0', commissionPerLot: '2' }))
      .toEqual({ spreadPips: 0.75, slippagePips: 0, commissionPerLot: 2 });
  });

  it('posts only instrument, timeframe and explicit costs to the evaluation route', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ status: 'ok', data: result }));
    vi.stubGlobal('fetch', fetcher);
    const costs = { spreadPips: 0.75, slippagePips: 1, commissionPerLot: 2 };
    await expect(requestReplay('EUR/USD', '4h', costs)).resolves.toEqual(result);
    expect(fetcher).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/copilot\/evaluation$/), expect.objectContaining({
      method: 'POST', body: JSON.stringify({ instrument: 'EUR/USD', timeframe: '4h', ...costs }),
    }));
  });

  it('renders source, coverage, warnings, exclusions, assumptions and each split including empty splits', () => {
    const html = renderToStaticMarkup(createElement(ReplayResults, { result }));
    for (const text of [
      'Insufficient evidence', 'Fixture warning.', 'reference', 'partial', '1 of 2', 'missing candles',
      'Development', 'Validation', 'Out of sample', 'No samples', 'Breakeven', 'Net P/L',
      'Non-directional records', 'Commission per lot per side',
    ]) expect(html).toContain(text);
  });

  it('explains that the chronological out-of-sample split is retrospective, not model validation', () => {
    const html = renderToStaticMarkup(createElement(ReplayResults, { result }));
    for (const text of ['retrospective', 'fixed-rule replay', 'pre-registered', 'prospective validation', 'walk-forward training', 'model calibration']) {
      expect(html).toContain(text);
    }
  });
});
