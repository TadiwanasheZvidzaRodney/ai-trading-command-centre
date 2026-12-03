import type { CalendarService } from '@atc/economic-calendar';
import type { MarketDataService } from '@atc/market-data';
import type { NewsService } from '@atc/news';
import {
  TIMEFRAME_MS,
  type Candle,
  type InstrumentSymbol,
  type Quote,
  type Timeframe,
} from '@atc/shared';
import type { TechnicalAnalysisService, TechnicalIndicators } from '@atc/technical-analysis';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors.js';
import { CopilotAnalysisService } from './service.js';
import type {
  CopilotAnalysisDocument,
  CopilotAnalysisStore,
  CopilotAnalysisSummary,
} from './store.js';

const NOW = new Date('2026-11-20T12:00:00.000Z');

function candles(count = 80, period = 3_600_000): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 1.08 + index * 0.0001;
    return {
      time: NOW.getTime() - (count - index) * period,
      open: close - 0.0002,
      high: close + 0.0004,
      low: close - 0.0004,
      close,
      volume: null,
    };
  });
}

function quote(overrides: Partial<Quote> = {}): Quote {
  return {
    instrument: 'EUR/USD',
    bid: 1.0878,
    ask: 1.088,
    mid: 1.0879,
    spread: 0.0002,
    provider: {
      id: 'fixture',
      displayName: 'Fixture provider',
      quality: 'reference',
    },
    observedAt: NOW.toISOString(),
    fetchedAt: NOW.toISOString(),
    ageSeconds: 5,
    stale: false,
    quality: 'reference',
    proxy: false,
    ...overrides,
  };
}

function indicators(): TechnicalIndicators {
  const series = <T>(value: T | null): Array<T | null> => [null, null, value];
  return {
    timestamp: NOW.getTime(),
    instrument: 'EUR/USD',
    timeframe: '1h',
    indicators: {
      sma_20: series(1.08),
      sma_50: series(1.07),
      ema_9: series({ value: 1.081, alpha: 0.2 }),
      ema_21: series({ value: 1.079, alpha: 0.1 }),
      rsi_14: series(58),
      macd: series({ macd: 0.001, signal: 0.0008, histogram: 0.0002 }),
      atr_14: series(0.0012),
      adx_14: series(24),
      bbands_20_2: series({ upper: 1.09, middle: 1.08, lower: 1.07 }),
      stochastic_14_3_3: series({ k: 61, d: 58 }),
    } as TechnicalIndicators['indicators'],
    structure: {
      trend: {
        direction: 'up',
        strength: 72,
        start_timestamp: Date.UTC(2026, 10, 15),
        start_price: 1.07,
      },
      resistance_levels: [
        { type: 'high', timestamp: NOW.getTime(), price: 1.09, candle_index: 5, touches: 3 },
        { type: 'high', timestamp: NOW.getTime(), price: 1.095, candle_index: 6, touches: 2 },
      ],
      support_levels: [
        { type: 'low', timestamp: NOW.getTime(), price: 1.075, candle_index: 7, touches: 4 },
      ],
      swing_high: { price: 1.09, timestamp: NOW.getTime() },
      swing_low: { price: 1.07, timestamp: NOW.getTime() },
    },
    patterns: [
      { pattern: 'engulfing_bull', index: 10, confidence: 86, description: 'Bullish engulfing' },
      { pattern: 'doji', index: 11, confidence: 30, description: 'Indecision' },
    ],
    current_candle: {
      timestamp: candles()[10]!.time,
      open: candles()[10]!.open,
      high: candles()[10]!.high,
      low: candles()[10]!.low,
      close: candles()[10]!.close,
    },
    calculated_at: NOW.toISOString(),
  };
}

class MemoryStore implements CopilotAnalysisStore {
  readonly documents: CopilotAnalysisDocument[] = [];

  async save(document: CopilotAnalysisDocument): Promise<void> {
    this.documents.push(document);
  }

  async list(query: {
    instrument: InstrumentSymbol;
    timeframe: Timeframe;
    limit: number;
  }): Promise<CopilotAnalysisSummary[]> {
    return this.documents
      .filter(
        (document) =>
          document.instrument === query.instrument && document.timeframe === query.timeframe,
      )
      .slice(-query.limit)
      .reverse()
      .map((document) => ({
        id: document.id,
        input_hash: document.report.input_hash,
        generated_at: document.report.generated_at,
        model: document.report.model,
        summary: 'stored summary',
        instrument: document.instrument,
        timeframe: document.timeframe,
      }));
  }
}

interface Fixtures {
  marketData: MarketDataService;
  calendar: CalendarService;
  news: NewsService;
  technical: Pick<TechnicalAnalysisService, 'analyze'>;
}

function fixtures(
  overrides: {
    quoteResult?: Quote | Error;
    candleResult?: Candle[];
    candleProxy?: boolean;
    calendarResult?: unknown;
    newsResult?: unknown;
  } = {},
): Fixtures {
  const quoteResult = overrides.quoteResult ?? quote();
  const candleResult = overrides.candleResult ?? candles();

  return {
    marketData: {
      getQuote: async () => {
        if (quoteResult instanceof Error) throw quoteResult;
        return quoteResult;
      },
      getCandles: async (instrument: InstrumentSymbol, timeframe: Timeframe) => {
        const values = overrides.candleResult ?? candles(80, TIMEFRAME_MS[timeframe]);
        return {
          series: {
            instrument,
            timeframe,
            candles: values,
            provider: {
              id: 'fixture-candles',
              displayName: 'Fixture candles',
              quality: overrides.candleProxy ? 'proxy' : 'reference',
            },
            quality: overrides.candleProxy ? 'proxy' : 'reference',
            proxy: overrides.candleProxy ?? false,
            fetchedAt: NOW.toISOString(),
            from: new Date(values[0]?.time ?? NOW.getTime()).toISOString(),
            to: new Date(values.at(-1)?.time ?? NOW.getTime()).toISOString(),
            gaps: [],
            duplicatesRemoved: 0,
            notes: [],
          },
          cached: false,
        };
      },
    } as unknown as MarketDataService,
    calendar: {
      getCalendar: async () => {
        if (overrides.calendarResult instanceof Error) throw overrides.calendarResult;
        return (
          overrides.calendarResult ?? {
            events: [
              {
                id: 'event-1',
                externalId: 'evt-1',
                title: 'US CPI',
                currency: 'USD',
                country: 'US',
                impact: 'high',
                scheduledAt: new Date(NOW.getTime() + 2 * 3_600_000).toISOString(),
                forecast: '3.2%',
                previous: '3.1%',
                actual: null,
                source: 'fixture',
                fetchedAt: NOW.toISOString(),
                instruments: ['EUR/USD'],
              },
              {
                id: 'event-2',
                externalId: 'evt-2',
                title: 'Bank holiday',
                currency: 'USD',
                country: 'US',
                impact: 'holiday',
                scheduledAt: new Date(NOW.getTime() + 4 * 3_600_000).toISOString(),
                forecast: null,
                previous: null,
                actual: null,
                source: 'fixture',
                fetchedAt: NOW.toISOString(),
                instruments: ['EUR/USD'],
              },
            ],
            provider: { id: 'fixture', displayName: 'Fixture', quality: 'reference' },
            weekStart: NOW.toISOString(),
            weekEnd: new Date(NOW.getTime() + 7 * 86_400_000).toISOString(),
            fetchedAt: NOW.toISOString(),
            cached: false,
            skippedCount: 0,
            error: null,
            notes: [],
          }
        );
      },
    } as unknown as CalendarService,
    news: {
      getNews: async () => {
        if (overrides.newsResult instanceof Error) throw overrides.newsResult;
        return (
          overrides.newsResult ?? {
            items: [
              {
                id: 'news-1',
                title: 'ECB officials signal patience',
                summary: '',
                url: 'https://example.com/1',
                source: 'example.com',
                publishedAt: NOW.toISOString(),
                fetchedAt: NOW.toISOString(),
                currencies: ['EUR'],
                instruments: ['EUR/USD'],
                relevance: 0.9,
                tags: ['ecb', 'rates'],
              },
            ],
            provider: { id: 'fixture', displayName: 'Fixture', quality: 'reference' },
            sources: [],
            fetchedAt: NOW.toISOString(),
            cached: false,
            duplicatesRemoved: 0,
            skippedCount: 0,
            error: null,
            notes: [],
          }
        );
      },
    } as unknown as NewsService,
    technical: {
      analyze: async () => indicators(),
    },
  };
}

function service(
  fake: Fixtures,
  options: {
    provider?: 'disabled' | 'gemini' | 'ollama' | 'openai-compatible';
    store?: MemoryStore;
  } = {},
): CopilotAnalysisService {
  return new CopilotAnalysisService({
    env: {
      AI_PROVIDER: options.provider ?? 'disabled',
      AI_BASE_URL: 'http://copilot.test/v1',
      AI_API_KEY: 'test-api-key',
      AI_MODEL: 'fixture-model',
      AI_TIMEOUT_MS: 5_000,
    },
    marketData: fake.marketData,
    calendar: fake.calendar,
    news: fake.news,
    technical: fake.technical as unknown as TechnicalAnalysisService,
    store: options.store,
    now: () => NOW,
  });
}

const request = {
  instrument: 'EUR/USD' as const,
  timeframe: '1h' as const,
  lookback: 80,
  model: 'auto' as const,
  temperature: 0.7,
  include_history: false,
};

describe('CopilotAnalysisService', () => {
  it('builds causal evidence, normalises technical values and persists the report', async () => {
    const fake = fixtures();
    const store = new MemoryStore();
    const report = await service(fake, { store }).analyze(request);

    expect(report.fallback).toBe(true);
    expect(report.report).toContain('Facts Only');
    expect(report.evidence.instrument).toBe('EUR/USD');
    expect(report.evidence.candle_count).toBe(80);
    expect(report.evidence.quote.provider).toBe('fixture');
    expect(report.evidence.structure.trend).toBe('uptrend');
    expect(report.evidence.structure.trend_strength).toBeCloseTo(0.72);
    expect(report.evidence.patterns_detected[0]).toEqual({
      type: 'engulfing_bull',
      confidence: 0.86,
      candle_index: 10,
    });
    expect(report.evidence.indicators_used).toContain('rsi_14');
    expect(report.evidence.macro_events).toHaveLength(1);
    expect(report.evidence.macro_events[0]?.event).toBe('US CPI');
    expect(report.evidence.recent_news_themes).toEqual(['ecb', 'rates']);

    expect(store.documents).toHaveLength(1);
    expect(store.documents[0]?.instrument).toBe('EUR/USD');
    expect(store.documents[0]?.report.input_hash).toBe(report.input_hash);
  });

  it('returns the exact analyzed closed-candle snapshot with the report', async () => {
    const report = await service(fixtures()).analyze(request);

    expect(report.candle_snapshot).toMatchObject({
      id: report.evidence.snapshot?.id,
      inputHash: report.evidence.snapshot?.input_hash,
      series: { candles: candles() },
    });
  });

  it('reports facts-only health when no model is configured', async () => {
    const health = await service(fixtures()).healthCheck();
    expect(health.status).toBe('ok');
    expect(health.message).toContain('Facts-only');
  });

  it('fails closed when a quote is unavailable', async () => {
    const fake = fixtures({ quoteResult: new Error('provider down') });
    await expect(service(fake).analyze(request)).rejects.toMatchObject({
      code: 'QUOTE_UNAVAILABLE',
      statusCode: 503,
    });
  });

  it('fails closed when no candles are available', async () => {
    const fake = fixtures({ candleResult: [] });
    await expect(service(fake).analyze(request)).rejects.toMatchObject({
      code: 'NO_CANDLES_AVAILABLE',
      statusCode: 503,
    });
  });

  it('does not call an AI provider when candle evidence is unsafe', async () => {
    const fetchMock = vi.fn(async (): Promise<Response> => Response.json({ choices: [] }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        service(fixtures({ candleProxy: true }), { provider: 'openai-compatible' }).analyze(
          request,
        ),
      ).rejects.toMatchObject({
        code: 'DATA_NOT_DECISION_READY',
        statusCode: 503,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('continues without calendar or news data when those feeds fail', async () => {
    const fake = fixtures({
      calendarResult: new Error('calendar down'),
      newsResult: new Error('news down'),
    });
    const report = await service(fake).analyze(request);
    expect(report.evidence.macro_events).toEqual([]);
    expect(report.evidence.recent_news_themes).toEqual([]);
  });

  it('caps aligned evidence at medium when directional corroboration is unverified', async () => {
    const report = await service(fixtures()).analyze(request);

    expect(report.evidence.evidence_strength).toMatchObject({
      version: 1,
      level: 'medium',
      direction: 'bullish',
    });
  });

  it('caps evidence strength when calendar or news is unavailable', async () => {
    const report = await service(fixtures({ calendarResult: new Error('calendar down') })).analyze(
      request,
    );

    expect(report.evidence.evidence_strength).toMatchObject({
      level: 'low',
      direction: 'bullish',
    });
    expect(report.evidence.source_status?.calendar).toBe('unavailable');
  });

  it('caps evidence strength for fewer closed candles than requested', async () => {
    const report = await service(fixtures({ candleResult: candles(70) })).analyze(request);

    expect(report.evidence.evidence_strength?.level).toBe('low');
    expect(report.evidence.evidence_strength?.limitations).toContain(
      'Fewer closed candles than requested are available.',
    );
  });

  it('shows neutral, low-strength evidence when trend and averages conflict', async () => {
    const fake = fixtures();
    const conflicted = indicators();
    conflicted.indicators.sma_20 = [null, 1.06];
    fake.technical.analyze = async () => conflicted;
    const report = await service(fake).analyze(request);

    expect(report.evidence.evidence_strength).toMatchObject({
      level: 'low',
      direction: 'neutral',
    });
    expect(report.evidence.evidence_strength?.conflicting).toContain(
      'The 20-period average is below the 50-period average.',
    );
    expect(report.evidence.evidence_strength?.conflicting).toContain(
      'Market structure is uptrend.',
    );
  });

  it('identifies bearish alignment when the latest close and averages agree with a downtrend', async () => {
    const fake = fixtures();
    const bearish = indicators();
    bearish.structure.trend.direction = 'down';
    bearish.indicators.sma_20 = [null, 1.09];
    bearish.indicators.sma_50 = [null, 1.1];
    fake.technical.analyze = async () => bearish;

    const report = await service(fake).analyze(request);
    expect(report.evidence.evidence_strength).toMatchObject({
      level: 'medium',
      direction: 'bearish',
    });
  });

  it('does not treat one provider as independent corroboration', async () => {
    const report = await service(
      fixtures({
        quoteResult: quote({
          provider: { id: 'fixture-candles', displayName: 'Fixture', quality: 'reference' },
        }),
      }),
    ).analyze(request);

    expect(report.evidence.evidence_strength).toMatchObject({
      level: 'low',
      direction: 'bullish',
    });
  });

  it('returns persisted history for the requested instrument and timeframe', async () => {
    const store = new MemoryStore();
    const copilot = service(fixtures(), { store });
    await copilot.analyze(request);
    await copilot.analyze({ ...request, timeframe: '4h' as const });

    const history = (await copilot.getHistory({
      instrument: 'EUR/USD',
      timeframe: '1h',
      limit: 10,
    })) as CopilotAnalysisSummary[];

    expect(history).toHaveLength(1);
    expect(history[0]?.instrument).toBe('EUR/USD');
    expect(history[0]?.timeframe).toBe('1h');
  });

  it('marks health degraded after a provider error', async () => {
    const fake = fixtures();
    const engine = {
      analyze: async () => {
        throw new Error('model endpoint refused');
      },
      getAvailableProviders: () => ['gemini'],
      healthCheck: async () => ({}),
    };
    const copilot = new CopilotAnalysisService({
      env: { AI_PROVIDER: 'gemini', AI_TIMEOUT_MS: 5_000 },
      marketData: fake.marketData,
      calendar: fake.calendar,
      news: fake.news,
      technical: fake.technical as unknown as TechnicalAnalysisService,
      engine: engine as never,
      now: () => NOW,
    });

    await expect(copilot.analyze(request)).rejects.toBeInstanceOf(Error);
    const health = await copilot.healthCheck();
    expect(health.status).toBe('degraded');
  });

  it('retains missing bid/ask as null without inventing executable prices', async () => {
    const fake = fixtures({ quoteResult: quote({ mid: 1.1, bid: null, ask: null, spread: null }) });
    const report = await service(fake).analyze(request);
    expect(report.evidence.quote.bid).toBeNull();
    expect(report.evidence.quote.ask).toBeNull();
    expect(report.evidence.quote.spread).toBeNull();
  });

  it('rejects invalid requests before fetching evidence', async () => {
    const copilot = service(fixtures());
    await expect(copilot.analyze({ ...request, instrument: 'UNKNOWN' })).rejects.toThrow();
    await expect(copilot.getHistory({ ...request, limit: 1000 })).rejects.toThrow();
  });

  it('does not report an untested configured provider as healthy', async () => {
    const copilot = service(fixtures(), { provider: 'ollama' });
    expect(await copilot.healthCheck()).toMatchObject({
      status: 'degraded',
      lastSuccessAt: null,
      lastErrorAt: null,
    });
  });

  it('tracks fallback, recovery and stable error timestamps', async () => {
    const fake = fixtures();
    const baseReport = await service(fake).analyze(request);
    const analyze = vi
      .fn()
      .mockResolvedValueOnce({ ...baseReport, fallback_reason: 'endpoint unavailable' })
      .mockResolvedValueOnce({
        ...baseReport,
        fallback: false,
        model: 'ollama',
        fallback_reason: undefined,
      });
    const copilot = new CopilotAnalysisService({
      env: { AI_PROVIDER: 'ollama', AI_TIMEOUT_MS: 5_000 },
      ...fake,
      technical: fake.technical as TechnicalAnalysisService,
      engine: { analyze, getAvailableProviders: () => ['ollama'] } as never,
      now: () => NOW,
    });

    await copilot.analyze(request);
    expect(await copilot.healthCheck()).toMatchObject({
      status: 'degraded',
      lastError: 'endpoint unavailable',
      lastErrorAt: NOW.toISOString(),
    });
    await copilot.analyze(request);
    expect(await copilot.healthCheck()).toMatchObject({
      status: 'ok',
      lastSuccessAt: baseReport.generated_at,
      lastError: null,
      lastErrorAt: null,
    });
  });

  it('shows a sanitized facts-only fallback and degraded health after an upstream error', async () => {
    const fetchMock = vi.fn(async (input: unknown): Promise<Response> => {
      const url = String(input);
      if (url.endsWith('/models')) return Response.json({ data: [] });
      if (url.endsWith('/chat/completions')) {
        return new Response(
          JSON.stringify({
            error:
              'Rejected token UPSTREAM_PRIVATE_TOKEN_SENTINEL for account ACCOUNT_PRIVATE_SENTINEL',
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected mocked fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const copilot = service(fixtures(), { provider: 'openai-compatible' });
      const report = await copilot.analyze(request);
      const health = await copilot.healthCheck();

      expect(report.fallback).toBe(true);
      expect(report.report).toContain('Facts Only');
      expect(report.fallback_reason).toBeDefined();
      expect(health.status).toBe('degraded');
      expect(health.message).toContain('facts-only fallback');
      const visibleState = JSON.stringify({
        fallbackReason: report.fallback_reason,
        report: report.report,
        health,
      });
      expect(visibleState).not.toContain('UPSTREAM_PRIVATE_TOKEN_SENTINEL');
      expect(visibleState).not.toContain('ACCOUNT_PRIVATE_SENTINEL');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('AppError contract', () => {
  it('carries a status code and code for structured API errors', () => {
    const error = new AppError(503, 'QUOTE_UNAVAILABLE', 'No quote');
    expect(error.statusCode).toBe(503);
    expect(error.code).toBe('QUOTE_UNAVAILABLE');
  });
});
