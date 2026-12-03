import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  report: {
    id: 'analysis_123e4567-e89b-42d3-a456-426614174000',
    input_hash: 'not-the-saved-id',
    generated_at: '2026-12-01T10:00:00.000Z',
    summary: 'Synthetic saved analysis',
    model: null,
  },
  hasHistory: true,
  isLoading: false,
  error: null as Error | null,
  generate: vi.fn(),
}));

vi.mock('@/lib/hooks', () => ({
  useCopilotAnalysis: () => ({ data: null, isGenerating: false, error: null, generate: state.generate }),
  useCopilotHistory: () => ({
    data: state.isLoading || state.error ? null : { reports: state.hasHistory ? [state.report] : [] },
    isLoading: state.isLoading,
    error: state.error,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/components/AIAnalysisReport', () => ({ AIAnalysisReport: () => null }));
vi.mock('@/components/CopilotSetup', () => ({ CopilotSetup: () => null }));
vi.mock('@/components/PriceChart', () => ({ PriceChart: () => null }));
vi.mock('@/components/TradeIdeasHighlight', () => ({ TradeIdeasHighlight: () => null }));
vi.mock('@/components/ScenarioEvaluation', () => ({ ScenarioEvaluation: () => null }));
vi.mock('@/components/private-library/PrivateCopilot', () => ({ PrivateCopilot: () => null }));
vi.mock('@/components/private-library/SavedReportHistory', () => import('./SavedReportHistory'));

import CopilotPage from '../../app/copilot/page';

describe('Copilot saved report discovery', () => {
  beforeEach(() => {
    state.hasHistory = true;
    state.isLoading = false;
    state.error = null;
    state.generate.mockClear();
  });

  it('shows a labeled saved ID and a static outcome link before any analysis is generated', () => {
    const html = renderToStaticMarkup(createElement(CopilotPage));

    expect(html).toContain('Ready to analyze');
    expect(html).toContain('Recent Analyses');
    expect(html).toContain('Synthetic saved analysis');
    expect(html).toContain('Saved scenario ID');
    expect(html).toContain(`<code>${state.report.id}</code>`);
    expect(html).toContain('href="/knowledge#reviewed-outcome"');
    expect(html).not.toContain(state.report.input_hash);
    expect(state.generate).not.toHaveBeenCalled();
  });

  it('distinguishes loading, empty and failed history even without a current report', () => {
    state.isLoading = true;
    expect(renderToStaticMarkup(createElement(CopilotPage))).toContain('Loading saved analyses');

    state.isLoading = false;
    state.hasHistory = false;
    expect(renderToStaticMarkup(createElement(CopilotPage))).toContain('No saved analyses for this instrument and timeframe');

    state.error = new Error('fixture diagnostic');
    const error = renderToStaticMarkup(createElement(CopilotPage));
    expect(error).toContain('Could not load saved analyses');
    expect(error).toContain('Retry history');
    expect(error).not.toContain('fixture diagnostic');
  });
});
