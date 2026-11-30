import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CopilotAnalysisResponse } from '../lib/hooks';
import { AIAnalysisReport } from './AIAnalysisReport';

const report: CopilotAnalysisResponse = {
  report: 'Market analysis',
  model: 'openai-compatible',
  model_version: 'configured-model',
  temperature: 0.7,
  generated_at: '2026-11-20T12:00:00.000Z',
  inference_time_ms: 20,
  input_hash: 'test-hash',
  evidence: {
    instrument: 'EUR/USD',
    timeframe: '1h',
    lookback: 100,
    candle_count: 100,
    latest_candle_time: '2026-11-20T11:00:00.000Z',
    indicators_used: [],
    patterns_detected: [],
    quote: { bid: 1.08, ask: 1.09, mid: 1.085, spread: 0.01, fetched_at: '2026-11-20T12:00:00.000Z' },
    structure: { trend: 'range', trend_strength: 0, resistance_levels: [], support_levels: [] },
    macro_events: [],
    recent_news_themes: [],
  },
};

describe('Copilot report provider status', () => {
  it('displays the configured model for a successful AI report', () => {
    const html = renderToStaticMarkup(createElement(AIAnalysisReport, {
      report,
      inferenceTimeMs: 20,
    }));
    expect(html).toContain('configured-model');
    expect(html).toContain('openai-compatible');
  });

  it('identifies facts-only output even when a provider was selected before failure', () => {
    const html = renderToStaticMarkup(createElement(AIAnalysisReport, {
      report: { ...report, model_version: undefined },
      fallback: true,
      fallbackReason: 'OpenAI-compatible HTTP 401',
      inferenceTimeMs: 20,
    }));
    expect(html).toContain('Showing analysis facts only');
    expect(html).toContain('Fallback analysis');
    expect(html).toContain('HTTP 401');
  });
});
