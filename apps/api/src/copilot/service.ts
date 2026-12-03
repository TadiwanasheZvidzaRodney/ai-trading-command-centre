import {
  AIAnalysisService as CopilotEngine,
  type AnalysisReport,
  type Evidence,
} from '@atc/ai-copilot';
import type { Env } from '@atc/config';
import type { CalendarService } from '@atc/economic-calendar';
import type { MarketDataService } from '@atc/market-data';
import type { NewsService } from '@atc/news';
import {
  PAPER_QUOTE_MAX_AGE_SECONDS,
  quoteSchema,
  type CandleSnapshot,
  type InstrumentSymbol,
  type Quote,
} from '@atc/shared';
import {
  TechnicalAnalysisService,
  type PatternDetection,
  type PriceLevel,
  type Structure,
} from '@atc/technical-analysis';
import { randomUUID } from 'node:crypto';
import { AppError } from '../errors.js';
import { AnalysisSnapshotService } from '../technical/snapshot.js';
import type { AIAnalysisHealth, AIAnalysisService } from './routes.js';
import { analyzeRequestSchema, historyRequestSchema, type AnalyzeRequest } from './types.js';
import { type CopilotAnalysisDocument, type CopilotAnalysisStore } from './store.js';

export interface CopilotLogger {
  info?(context: Record<string, unknown>, message: string): void;
  warn?(context: Record<string, unknown>, message: string): void;
  error?(context: Record<string, unknown>, message: string): void;
}

export interface CopilotAnalysisServiceOptions {
  env: Pick<Env, 'AI_PROVIDER' | 'AI_BASE_URL' | 'AI_API_KEY' | 'AI_MODEL' | 'AI_TIMEOUT_MS'>;
  marketData: MarketDataService;
  calendar: CalendarService;
  news: NewsService;
  technical?: TechnicalAnalysisService;
  snapshots?: AnalysisSnapshotService;
  store?: CopilotAnalysisStore;
  engine?: CopilotEngine;
  logger?: CopilotLogger;
  now?: () => Date;
}

const INDICATOR_NAMES = [
  'sma_20',
  'sma_50',
  'ema_9',
  'ema_21',
  'rsi_14',
  'macd',
  'atr_14',
  'adx_14',
  'bbands_20_2',
  'stochastic_14_3_3',
] as const;

function createEngine(env: CopilotAnalysisServiceOptions['env']): CopilotEngine {
  switch (env.AI_PROVIDER) {
    case 'gemini':
      return new CopilotEngine({
        provider: 'gemini',
        geminiApiKey: env.AI_API_KEY,
        geminiModel: env.AI_MODEL,
        timeoutMs: env.AI_TIMEOUT_MS,
      });
    case 'ollama':
      return new CopilotEngine({
        provider: 'ollama',
        ollamaBaseUrl: env.AI_BASE_URL,
        ollamaModel: env.AI_MODEL,
        timeoutMs: env.AI_TIMEOUT_MS,
      });
    case 'openai-compatible':
      return new CopilotEngine({
        provider: 'openai-compatible',
        openaiBaseUrl: env.AI_BASE_URL,
        openaiApiKey: env.AI_API_KEY,
        openaiModel: env.AI_MODEL,
        timeoutMs: env.AI_TIMEOUT_MS,
      });
    default:
      return new CopilotEngine({ provider: 'disabled' });
  }
}

function trendLabel(direction: Structure['trend']['direction']): 'uptrend' | 'downtrend' | 'range' {
  if (direction === 'up') return 'uptrend';
  if (direction === 'down') return 'downtrend';
  return 'range';
}

function mapLevels(levels: readonly PriceLevel[]): Array<{ price: number; touches: number }> {
  return levels.slice(0, 3).map((level) => ({
    price: level.price,
    touches: Math.max(0, Math.round(level.touches)),
  }));
}

function mapPatterns(patterns: readonly PatternDetection[]): Evidence['patterns_detected'] {
  return patterns.slice(0, 5).map((pattern) => ({
    type: pattern.pattern,
    confidence: Math.min(1, Math.max(0, pattern.confidence / 100)),
    candle_index: Math.max(0, Math.round(pattern.index)),
  }));
}

function usedIndicators(indicators: Record<string, unknown>): string[] {
  return INDICATOR_NAMES.filter((name) => {
    const series = indicators[name];
    if (!Array.isArray(series) || series.length === 0) return false;
    const last = series[series.length - 1];
    if (last === null || last === undefined) return false;
    if (typeof last === 'object') return true;
    return typeof last === 'number' && Number.isFinite(last);
  });
}

function quoteEvidence(quote: Quote): Evidence['quote'] {
  return {
    bid: quote.bid,
    ask: quote.ask,
    mid: quote.mid,
    spread: quote.spread,
    fetched_at: quote.fetchedAt,
    observed_at: quote.observedAt,
    provider: quote.provider.id,
    quality: quote.quality,
    age_seconds: quote.ageSeconds,
    stale: quote.stale,
    proxy: quote.proxy,
  };
}

function evidenceStrength(
  snapshot: CandleSnapshot,
  quote: Quote,
  trend: Evidence['structure']['trend'],
  indicators: NonNullable<Evidence['indicator_values']>,
  calendar: 'available' | 'unavailable',
  news: 'available' | 'unavailable',
  hasEvents: boolean,
  hasNewsThemes: boolean,
): NonNullable<Evidence['evidence_strength']> {
  const supporting: string[] = [];
  const conflicting: string[] = [];
  const limitations = [
    'Evidence strength is not a probability, forecast accuracy measure, or guarantee of profit.',
    'Indicators share the same candle history; different provider names do not prove independent underlying data.',
    'Calendar events and news themes are context, not independent confirmation of market direction.',
    'Independent directional corroboration is not verified; high evidence strength is unavailable.',
  ];
  const sma20 = indicators.sma_20;
  const sma50 = indicators.sma_50;
  const close = snapshot.series.candles.at(-1)?.close;
  let direction: 'bullish' | 'bearish' | 'neutral' = 'neutral';
  if (typeof sma20 !== 'number' || typeof sma50 !== 'number' || close === undefined) {
    limitations.push(
      'Trend assessment requires the latest close and both 20- and 50-period simple moving averages.',
    );
  } else if (trend === 'uptrend' && sma20 > sma50 && close > sma20) {
    direction = 'bullish';
    supporting.push(
      'The trend is up, the 20-period average is above the 50-period average, and the latest close is above the 20-period average.',
    );
  } else if (trend === 'downtrend' && sma20 < sma50 && close < sma20) {
    direction = 'bearish';
    supporting.push(
      'The trend is down, the 20-period average is below the 50-period average, and the latest close is below the 20-period average.',
    );
  } else {
    conflicting.push(
      `Market structure is ${trend}.`,
      sma20 > sma50
        ? 'The 20-period average is above the 50-period average.'
        : sma20 < sma50
          ? 'The 20-period average is below the 50-period average.'
          : 'The 20-period and 50-period averages are equal.',
      close > sma20
        ? 'The latest close is above the 20-period average.'
        : close < sma20
          ? 'The latest close is below the 20-period average.'
          : 'The latest close equals the 20-period average.',
    );
  }

  if (calendar === 'unavailable')
    limitations.push('Economic calendar is unavailable or incomplete.');
  if (news === 'unavailable') limitations.push('News is unavailable or incomplete.');
  if (snapshot.series.candles.length < snapshot.requestedLookback)
    limitations.push('Fewer closed candles than requested are available.');
  if (quote.provider.id === snapshot.series.provider.id)
    limitations.push('Quote and candle data have the same provider identifier.');
  if (!hasEvents) limitations.push('No upcoming relevant calendar events are included.');
  if (!hasNewsThemes) limitations.push('No relevant news themes are included.');

  const limited =
    calendar === 'unavailable' ||
    news === 'unavailable' ||
    snapshot.series.candles.length < snapshot.requestedLookback ||
    quote.provider.id === snapshot.series.provider.id;
  const level = limited || direction === 'neutral' ? 'low' : 'medium';
  return { version: 1, level, direction, supporting, conflicting, limitations };
}

export class CopilotAnalysisService implements AIAnalysisService {
  private readonly engine: CopilotEngine;
  private readonly store: CopilotAnalysisStore | undefined;
  private readonly logger: CopilotLogger | undefined;
  private readonly now: () => Date;
  private readonly snapshots: AnalysisSnapshotService;
  private readonly marketData: MarketDataService;
  private readonly calendar: CalendarService;
  private readonly news: NewsService;

  private lastInferenceMs: number | null = null;
  private lastSuccessAt: string | null = null;
  private lastErrorAt: string | null = null;
  private lastError: string | null = null;

  constructor(options: CopilotAnalysisServiceOptions) {
    this.marketData = options.marketData;
    this.calendar = options.calendar;
    this.news = options.news;
    this.engine = options.engine ?? createEngine(options.env);
    this.store = options.store;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
    const technical =
      options.technical ??
      new TechnicalAnalysisService({
        warn: (context: Record<string, unknown>, message: string) =>
          options.logger?.warn?.(context, message),
        error: (context: Record<string, unknown>, message: string) =>
          options.logger?.error?.(context, message),
      });
    this.snapshots =
      options.snapshots ?? new AnalysisSnapshotService(this.marketData, technical, this.now);
  }

  async analyze(query: unknown): Promise<AnalysisReport & { candle_snapshot: CandleSnapshot }> {
    const request = analyzeRequestSchema.parse(query);
    const { evidence, snapshot } = await this.buildEvidence(request);

    let report: AnalysisReport;
    try {
      report = await this.engine.analyze(
        {
          instrument: request.instrument,
          timeframe: request.timeframe,
          lookback: request.lookback,
          model: request.model,
          temperature: request.temperature,
          include_history: request.include_history,
        },
        evidence,
      );
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : 'AI analysis failed';
      this.lastErrorAt = this.now().toISOString();
      throw error;
    }

    this.recordOutcome(report);

    if (this.store) {
      const createdAt = this.now();
      const document: CopilotAnalysisDocument = {
        id: `analysis_${randomUUID()}`,
        instrument: request.instrument,
        timeframe: request.timeframe,
        lookback: request.lookback,
        modelPreference: request.model,
        report,
        createdAt,
        createdAtIso: createdAt.toISOString(),
        snapshot,
      };
      try {
        await this.store.save(document);
      } catch (error) {
        this.logger?.warn?.(
          { err: error, instrument: request.instrument },
          'Failed to persist copilot analysis',
        );
      }
    }

    return { ...report, candle_snapshot: snapshot };
  }

  async getHistory(query: unknown): Promise<unknown[]> {
    const request = historyRequestSchema.parse(query);
    if (!this.store) return [];
    return this.store.list({
      instrument: request.instrument,
      timeframe: request.timeframe,
      limit: request.limit,
    });
  }

  async healthCheck(): Promise<AIAnalysisHealth> {
    const providers = this.engine.getAvailableProviders();
    if (providers.length === 0) {
      return {
        status: 'ok',
        latencyMs: 0,
        message:
          'Facts-only mode: no AI model configured; deterministic evidence reports remain available.',
        lastSuccessAt: this.lastSuccessAt,
        lastErrorAt: null,
        lastError: null,
      };
    }

    if (this.lastError) {
      return {
        status: 'degraded',
        latencyMs: this.lastInferenceMs ?? 0,
        message: `Using facts-only fallback: ${this.lastError}`,
        lastSuccessAt: this.lastSuccessAt,
        lastErrorAt: this.lastErrorAt,
        lastError: this.lastError,
      };
    }

    return {
      status: this.lastSuccessAt === null ? 'degraded' : 'ok',
      latencyMs: this.lastInferenceMs ?? 0,
      message:
        this.lastSuccessAt === null
          ? `Configured provider(s): ${providers.join(', ')}. No analysis has been requested yet.`
          : `Provider(s) ${providers.join(', ')} responded at ${this.lastSuccessAt}.`,
      lastSuccessAt: this.lastSuccessAt,
      lastErrorAt: null,
      lastError: null,
    };
  }

  private recordOutcome(report: AnalysisReport): void {
    this.lastInferenceMs = report.inference_time_ms;
    if (report.fallback) {
      this.lastError = report.fallback_reason ?? 'AI provider unavailable';
      this.lastErrorAt = this.now().toISOString();
      return;
    }
    this.lastError = null;
    this.lastErrorAt = null;
    this.lastSuccessAt = report.generated_at;
  }

  private async buildEvidence(
    request: AnalyzeRequest,
  ): Promise<{ evidence: Evidence; snapshot: CandleSnapshot }> {
    const { snapshot, analysis } = await this.snapshots.get(
      request.instrument,
      request.timeframe,
      request.lookback,
    );
    if (!snapshot.decisionReady)
      throw new AppError(
        503,
        'DATA_NOT_DECISION_READY',
        'Copilot requires fresh, direct, gap-free closed candle history. No model was called.',
        { snapshotId: snapshot.id, limitations: snapshot.limitations },
      );
    const candles = snapshot.series.candles;

    let quote: Quote;
    try {
      quote = quoteSchema.parse(await this.marketData.getQuote(request.instrument));
      const at = this.now().getTime();
      const age = (at - Date.parse(quote.observedAt)) / 1000;
      if (
        quote.instrument !== request.instrument ||
        quote.stale ||
        age > PAPER_QUOTE_MAX_AGE_SECONDS ||
        age < -5 ||
        Date.parse(quote.fetchedAt) > at + 5000 ||
        quote.proxy ||
        quote.quality === 'proxy' ||
        quote.quality === 'delayed' ||
        quote.provider.quality === 'proxy' ||
        quote.provider.quality === 'delayed'
      ) {
        throw new Error('Quote is stale, future-dated, mismatched, delayed or proxy data');
      }
      quote = { ...quote, ageSeconds: Math.max(0, Math.floor(age)) };
    } catch (error) {
      throw new AppError(
        503,
        'QUOTE_UNAVAILABLE',
        error instanceof Error ? error.message : `No quote available for ${request.instrument}`,
        { instrument: request.instrument },
      );
    }

    const [macroEvents, recentNewsThemes] = await Promise.all([
      this.loadMacroEvents(request.instrument),
      this.loadNewsThemes(request.instrument),
    ]);

    const latest = candles[candles.length - 1]!;

    const indicatorValues: NonNullable<Evidence['indicator_values']> = {};
    for (const name of usedIndicators(analysis.indicators as unknown as Record<string, unknown>)) {
      const values = analysis.indicators[name as keyof typeof analysis.indicators];
      const value = values.at(-1);
      if (typeof value === 'number' && Number.isFinite(value)) indicatorValues[name] = value;
      else if (value && typeof value === 'object') {
        indicatorValues[name] = Object.fromEntries(
          Object.entries(value).filter(
            ([, v]) => v === null || (typeof v === 'number' && Number.isFinite(v)),
          ),
        );
      }
    }
    const trend = trendLabel(analysis.structure.trend.direction);
    return {
      snapshot,
      evidence: {
        instrument: request.instrument,
        timeframe: request.timeframe,
        lookback: request.lookback,
        candle_count: candles.length,
        latest_candle_time: new Date(latest.time).toISOString(),
        indicators_used: usedIndicators(analysis.indicators as unknown as Record<string, unknown>),
        patterns_detected: mapPatterns(analysis.patterns),
        quote: quoteEvidence(quote),
        structure: {
          trend,
          trend_strength: Math.min(1, Math.max(0, analysis.structure.trend.strength / 100)),
          resistance_levels: mapLevels(analysis.structure.resistance_levels),
          support_levels: mapLevels(analysis.structure.support_levels),
        },
        macro_events: macroEvents.values,
        recent_news_themes: recentNewsThemes.values,
        source_status: { calendar: macroEvents.status, news: recentNewsThemes.status },
        indicator_values: indicatorValues,
        evidence_strength: evidenceStrength(
          snapshot,
          quote,
          trend,
          indicatorValues,
          macroEvents.status,
          recentNewsThemes.status,
          macroEvents.values.length > 0,
          recentNewsThemes.values.length > 0,
        ),
        snapshot: {
          id: snapshot.id,
          input_hash: snapshot.inputHash,
          as_of: snapshot.asOf,
          provider: snapshot.series.provider.id,
          quality: snapshot.series.quality,
          proxy: snapshot.series.proxy,
          closed_only: true,
          limitations: snapshot.limitations,
        },
      },
    };
  }

  private async loadMacroEvents(instrument: InstrumentSymbol): Promise<{
    values: Evidence['macro_events'];
    status: 'available' | 'unavailable';
  }> {
    const now = this.now();
    const from = now.toISOString();
    const to = new Date(now.getTime() + 7 * 86_400_000).toISOString();

    try {
      const feed = await this.calendar.getCalendar({
        from,
        to,
        instrument,
        limit: 10,
      });
      if (feed.error) throw new Error(feed.error);
      const values = feed.events
        .filter(
          (event) => event.impact === 'high' || event.impact === 'medium' || event.impact === 'low',
        )
        .map((event) => ({
          event: event.title,
          time: event.scheduledAt,
          impact: event.impact as 'high' | 'medium' | 'low',
          hours_until:
            Math.round(((Date.parse(event.scheduledAt) - now.getTime()) / 3_600_000) * 10) / 10,
        }))
        .filter((event) => event.hours_until >= 0);
      return { values, status: 'available' };
    } catch (error) {
      this.logger?.warn?.(
        { err: error, instrument },
        'Economic calendar unavailable; continuing without macro events',
      );
      return { values: [], status: 'unavailable' };
    }
  }

  private async loadNewsThemes(instrument: InstrumentSymbol): Promise<{
    values: string[];
    status: 'available' | 'unavailable';
  }> {
    try {
      const feed = await this.news.getNews({ instrument, limit: 8 });
      if (feed.error) throw new Error(feed.error);
      const themes = new Set<string>();
      for (const item of feed.items) {
        for (const tag of item.tags) {
          if (tag.trim().length > 0) themes.add(tag.trim());
          if (themes.size >= 8) break;
        }
        if (themes.size >= 8) break;
      }
      return { values: [...themes], status: 'available' };
    } catch (error) {
      this.logger?.warn?.(
        { err: error, instrument },
        'News feed unavailable; continuing without news themes',
      );
      return { values: [], status: 'unavailable' };
    }
  }
}
