'use client';

import type {
  BacktestConfig,
  BacktestTrade,
  Candle,
  CandleGap,
  CalendarFeed,
  CandleSeries,
  CandleSnapshot,
  DataQuality,
  EquityPoint,
  Impact,
  Instrument,
  InstrumentSymbol,
  NewsFeed,
  PerformanceMetrics,
  ProviderHealth,
  ProviderInfo,
  Quote,
  Task,
  Timeframe,
} from '@atc/shared';
import type { TechnicalIndicators, Structure, PatternDetection } from '@atc/technical-analysis';
import { useCallback, useEffect, useState } from 'react';
import useSWR, { type SWRConfiguration } from 'swr';
import { api } from './api';
import { requestCopilotResearch } from './copilotResearch';

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  timestamp: string;
  uptimeSeconds: number;
  tradingMode: string;
  liveTradingEnabled: boolean;
  authMode: 'disabled' | 'session';
  checks: {
    database: { status: 'ok' | 'error'; latencyMs: number };
  };
}

export interface ProvidersResponse {
  providers: ProviderHealth[];
  marketDataReadiness?: MarketDataReadiness;
  timestamp: string;
}

export interface MarketDataCapabilityReadiness {
  providerId: string;
  selected: boolean;
  configured: boolean;
  hasSuccessfulData: boolean;
  status: ProviderHealth['status'];
  lastSuccessAt: string | null;
  lastError?: string | null;
}

export interface MarketDataReadiness {
  quote?: MarketDataCapabilityReadiness | null;
  candle?: MarketDataCapabilityReadiness | null;
}

export interface AuthStatusResponse {
  mode: 'disabled' | 'session';
  authenticated: boolean;
  user: { id: string; username: string } | null;
  csrfToken: string;
  warning: string | null;
}

export interface SystemInfoResponse {
  name: string;
  version: string;
  environment: string;
  authMode: 'disabled' | 'session';
  tradingMode: string;
  liveTradingEnabled: boolean;
  timezone: string;
  schedulerEnabled: boolean;
  privateKnowledge: { configured: boolean; port: number | null };
  providers: {
    quote: string;
    candle: string;
    news: string;
    calendar: string;
    ai: string;
  };
}

export function useApi<T>(path: string | null, config?: SWRConfiguration<T>) {
  return useSWR<T>(path, (key: string) => api.get<T>(key), {
    revalidateOnFocus: false,
    ...config,
  });
}

export function useHealth() {
  return useApi<HealthResponse>('/health', { refreshInterval: 15_000 });
}

export function useProviders() {
  return useApi<ProvidersResponse>('/health/providers', { refreshInterval: 30_000 });
}

export function useAuthStatus() {
  return useApi<AuthStatusResponse>('/api/v1/auth/status');
}

export function useSystemInfo() {
  return useApi<SystemInfoResponse>('/api/v1/system/info');
}

export interface InstrumentsResponse {
  instruments: Instrument[];
  providers: { quote: ProviderInfo; candle: ProviderInfo };
  timestamp: string;
}

export interface MarketQuote extends Quote {
  cached: boolean;
}

export interface MarketQuoteError {
  instrument: InstrumentSymbol;
  code: string;
  message: string;
}

export interface QuotesResponse {
  quotes: MarketQuote[];
  errors: MarketQuoteError[];
  fetchedAt: string;
  timestamp: string;
}

export interface CandlesResponse {
  series: CandleSeries;
  cached: boolean;
  timestamp: string;
}

export function useInstruments() {
  return useApi<InstrumentsResponse>('/api/v1/instruments', {
    refreshInterval: 300_000,
  });
}

export function useMarketQuotes() {
  return useApi<QuotesResponse>('/api/v1/market/quotes', {
    refreshInterval: 15_000,
  });
}

export function useCandles(
  instrument: InstrumentSymbol | null,
  timeframe: Timeframe,
  limit = 200,
) {
  return useApi<CandlesResponse>(
    instrument
      ? `/api/v1/market/candles/${instrument}?timeframe=${timeframe}&limit=${limit}`
      : null,
    { refreshInterval: 60_000 },
  );
}

export interface TasksResponse {
  tasks: Task[];
  timestamp: string;
}

export function useTasks() {
  return useApi<TasksResponse>('/api/v1/tasks', { refreshInterval: 60_000 });
}

export interface NewsResponse extends NewsFeed {
  timestamp: string;
}

export interface NewsFilters {
  instrument?: InstrumentSymbol;
  limit?: number;
}

export function useNews(filters: NewsFilters = {}) {
  const params = new URLSearchParams();
  if (filters.instrument) params.set('instrument', filters.instrument);
  if (filters.limit) params.set('limit', String(filters.limit));
  const query = params.toString();
  return useApi<NewsResponse>(`/api/v1/news${query ? `?${query}` : ''}`, {
    refreshInterval: 120_000,
  });
}

export interface CalendarResponse extends CalendarFeed {
  timestamp: string;
}

export interface CalendarFilters {
  from?: string;
  to?: string;
  impact?: Impact;
  instrument?: InstrumentSymbol;
  limit?: number;
}

export function useCalendar(filters: CalendarFilters = {}) {
  const params = new URLSearchParams();
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.impact) params.set('impact', filters.impact);
  if (filters.instrument) params.set('instrument', filters.instrument);
  if (filters.limit) params.set('limit', String(filters.limit));
  const query = params.toString();
  return useApi<CalendarResponse>(`/api/v1/calendar${query ? `?${query}` : ''}`, {
    refreshInterval: 300_000,
  });
}

export type TechnicalResponse = TechnicalIndicators;

export interface AnalysisSnapshotResponse {
  snapshot: CandleSnapshot;
  analysis: TechnicalIndicators;
}

export function useAnalysisSnapshot(
  instrument: InstrumentSymbol | null, timeframe: Timeframe, lookback = 200,
) {
  return useApi<AnalysisSnapshotResponse>(instrument
    ? `/api/v1/analysis/snapshot/${instrument}/${timeframe}?lookback=${lookback}` : null,
  { refreshInterval: 60_000 });
}

export function useTechnical(
  instrument: InstrumentSymbol | null,
  timeframe: Timeframe,
  lookback = 200,
) {
  const { data, error, isLoading, mutate } = useApi<TechnicalIndicators>(
    instrument ? `/api/v1/technical/${instrument}/${timeframe}?lookback=${lookback}` : null,
    { refreshInterval: 60_000 },
  );

  return {
    data: data ?? null,
    error,
    isLoading,
    mutate,
  };
}

export interface StructureResponse {
  structure: Structure;
  instrument: string;
  timeframe: string;
  timestamp: string;
}

export function useTechnicalStructure(
  instrument: InstrumentSymbol | null,
  timeframe: Timeframe,
  lookback = 200,
) {
  const { data, error, isLoading, mutate } = useApi<Structure>(
    instrument
      ? `/api/v1/technical/${instrument}/${timeframe}/structure?lookback=${lookback}`
      : null,
    { refreshInterval: 60_000 },
  );

  return {
    data: data ? { structure: data } : null,
    error,
    isLoading,
    mutate,
  };
}

export interface PatternsResponse {
  patterns: PatternDetection[];
  instrument: string;
  timeframe: string;
  timestamp: string;
}

export function useTechnicalPatterns(
  instrument: InstrumentSymbol | null,
  timeframe: Timeframe,
  lookback = 200,
) {
  const { data, error, isLoading, mutate } = useApi<{ patterns: PatternDetection[] }>(
    instrument
      ? `/api/v1/technical/${instrument}/${timeframe}/patterns?lookback=${lookback}`
      : null,
    { refreshInterval: 60_000 },
  );

  return {
    data: data ?? null,
    error,
    isLoading,
    mutate,
  };
}

/* ---------- Copilot Analysis ---------- */

export interface CopilotAnalysisRequest {
  instrument: InstrumentSymbol;
  timeframe: Timeframe;
  lookback: number;
  model?: 'gemini' | 'ollama' | 'openai-compatible' | 'auto';
  temperature?: number;
  include_history?: boolean;
}

export interface CopilotAnalysisResponse {
  report: string; // Markdown
  model: string | null;
  model_version?: string;
  temperature: number;
  generated_at: string;
  inference_time_ms: number;
  input_hash: string;
  fallback?: boolean;
  fallback_reason?: string;
  candle_snapshot?: CandleSnapshot | null;
  evidence: {
    instrument: string;
    timeframe: string;
    lookback: number;
    candle_count: number;
    latest_candle_time: string;
    indicators_used: string[];
    patterns_detected: Array<{ type: string; confidence: number; candle_index: number }>;
    quote: Pick<Quote, 'bid' | 'ask' | 'mid' | 'spread'> & {
      fetched_at: string;
      provider?: string;
      quality?: Quote['quality'];
      age_seconds?: number;
      stale?: boolean;
      proxy?: boolean;
    };
    structure: {
      trend: 'uptrend' | 'downtrend' | 'range';
      trend_strength: number;
      resistance_levels: Array<{ price: number; touches: number; recent_bounce?: string }>;
      support_levels: Array<{ price: number; touches: number; recent_bounce?: string }>;
    };
    macro_events: Array<{ event: string; time: string; impact: string; hours_until: number }>;
    recent_news_themes: string[];
    snapshot?: {
      id: string;
      input_hash: string;
      as_of: string;
      provider: string;
      quality: string;
      proxy: boolean;
      closed_only: true;
      limitations: string[];
    };
    source_status?: { calendar: 'available' | 'unavailable'; news: 'available' | 'unavailable' };
    evidence_strength?: {
      version: 1;
      level: 'high' | 'medium' | 'low';
      direction: 'bullish' | 'bearish' | 'neutral';
      supporting: string[];
      conflicting: string[];
      limitations: string[];
    };
  };
}

export interface CopilotHistoryResponse {
  reports: Array<{
    input_hash: string;
    generated_at: string;
    model: string | null;
    summary?: string;
  }>;
}

export function useCopilotAnalysis(
  instrument: InstrumentSymbol | null,
  timeframe: Timeframe,
  lookback: number = 200,
) {
  const [isGenerating, setIsGenerating] = useState(false);
  const [data, setData] = useState<CopilotAnalysisResponse | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [snapshot, setSnapshot] = useState<CandleSnapshot | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  const generate = useCallback(async () => {
    if (!instrument) return;

    setIsGenerating(true);
    setError(null);
    setData(null);
    setSnapshot(null);
    setSnapshotError(null);

    try {
      const result = await requestCopilotResearch({
        instrument,
        timeframe,
        lookback,
        model: 'auto',
        temperature: 0.7,
      });
      setData(result.report);
      setSnapshot(result.snapshot);
      setSnapshotError(result.snapshotError);
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setIsGenerating(false);
    }
  }, [instrument, timeframe, lookback]);

  return { data, error, isGenerating, generate, snapshot, snapshotError };
}

export function useCopilotHistory(
  instrument: InstrumentSymbol | null,
  timeframe: Timeframe,
  limit: number = 10,
) {
  const [data, setData] = useState<CopilotHistoryResponse | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const fetch = useCallback(async () => {
    if (!instrument) return;

    setIsLoading(true);
    setError(null);

    try {
      const response = await api.post<CopilotHistoryResponse>(
        '/api/v1/copilot/history',
        {
          instrument,
          timeframe,
          limit,
        },
      );
      setData(response);
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setIsLoading(false);
    }
  }, [instrument, timeframe, limit]);

  useEffect(() => {
    // Kick off an async load when the query inputs change. The state updates
    // happen after the request settles, not during render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetch();
  }, [instrument, timeframe, fetch]);

  return { data, error, isLoading, refetch: fetch };
}

/* ---------- Paper Trading ---------- */

export interface PaperAccountResponse {
  startingBalance: number;
  currentBalance: number;
  equity: number;
  openEntryCosts: number;
  valuationStale: boolean;
  realizedPnL: number;
  unrealizedPnL: number;
  totalPnL: number;
  accountPnLPct: number;
  openPositions?: number;
  openOrders?: number;
  dailyPnL?: number;
  timestamp: string;
}

export interface PaperOrder {
  id: string;
  orderId?: string;
  instrument: InstrumentSymbol;
  side: 'buy' | 'sell';
  type?: 'market' | 'limit';
  quantity: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  status: 'pending' | 'filled' | 'closed' | 'cancelled' | 'rejected';
  notes?: string;
  createdAt: string;
  filledAt?: string | null;
  filledPrice?: number | null;
  commission?: number;
  slippage?: number;
}

export interface PaperPosition {
  id: string;
  positionId?: string;
  orderId: string;
  instrument: InstrumentSymbol;
  side: 'buy' | 'sell';
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  stopPrice?: number;
  targetPrice?: number;
  riskAmount?: number;
  unrealizedPnL: number;
  unrealizedPnLPct: number;
  openedAt: string;
  valuationStale?: boolean;
  valuationObservedAt?: string | null;
  valuationReason?: string | null;
}

export interface PaperTrade {
  id: string;
  tradeId?: string;
  instrument: InstrumentSymbol;
  side: 'buy' | 'sell';
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  grossPnL?: number;
  costs?: number;
  realizedPnL: number;
  realizedPnLPct?: number;
  rMultiple: number | null;
  duration?: string;
  closeReason?: 'stop' | 'target' | 'manual';
  notes?: string;
  openedAt?: string;
  createdAt?: string;
  closedAt: string;
}

export interface PaperAnalyticsResponse {
  totalTrades: number;
  openTrades: number;
  closedTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  legacyTrades: number;
  winRate: number;
  profitFactor: number | null;
  expectancy: number;
  maxDD: number;
  totalRealizedPnL: number;
  accountBalance: number;
  equity: number;
  averageR?: number | null;
  totalR?: number | null;
  averageWin?: number;
  averageLoss?: number;
  timestamp: string;
}

export interface RiskLimitsResponse {
  perTradeRiskPct: number;
  dailyLossPct: number;
  maxOpenRiskPct: number;
  maxPositions: number;
  minRR: number;
  correlationThreshold: number;
  maxLeverage?: number;
  eventBlackoutMinutes?: number;
  commissionPerLot?: number;
  slippagePips?: number;
  killSwitchEnabled?: boolean;
  killSwitchReason?: string | null;
}

export interface KillSwitchState {
  enabled: boolean;
  reason?: string;
  updatedAt?: string | null;
}

export function usePaperAccount() {
  return useApi<PaperAccountResponse>('/api/v1/paper/account', { refreshInterval: 10_000 });
}

export function usePaperOrders(filters?: { status?: string; instrument?: InstrumentSymbol }) {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.instrument) params.set('instrument', filters.instrument);
  const query = params.toString();
  return useApi<{ orders: PaperOrder[]; total: number }>(
    `/api/v1/paper-orders${query ? `?${query}` : ''}`,
    { refreshInterval: 10_000 },
  );
}

export function usePaperPositions() {
  return useApi<{ positions: PaperPosition[]; total: number }>('/api/v1/paper-positions', {
    refreshInterval: 10_000,
  });
}

export function usePaperTrades(page = 0, filters?: { instrument?: InstrumentSymbol }) {
  const params = new URLSearchParams();
  params.set('limit', '20');
  params.set('offset', String(page * 20));
  if (filters?.instrument) params.set('instrument', filters.instrument);
  const query = params.toString();
  return useApi<{ trades: PaperTrade[]; total: number; limit: number; offset: number }>(
    `/api/v1/paper-trades?${query}`,
    { refreshInterval: 30_000 },
  );
}

export function usePaperAnalytics() {
  return useApi<PaperAnalyticsResponse>('/api/v1/paper-analytics', { refreshInterval: 30_000 });
}

export function useRiskLimits() {
  return useApi<RiskLimitsResponse>('/api/v1/risk/limits', { refreshInterval: 300_000 });
}

export function useKillSwitch() {
  return useApi<KillSwitchState>('/api/v1/risk/kill-switch', { refreshInterval: 10_000 });
}

/* ---------- Backtesting ---------- */

export type BacktestSplitName = 'development' | 'validation' | 'outOfSample';

export type BacktestVerdict =
  | 'insufficient-evidence'
  | 'out-of-sample-profitable'
  | 'out-of-sample-not-profitable';

export interface BacktestStrategySummary {
  id: string;
  name: string;
  description: string;
  warmupBars: number;
  implementationVersion?: string;
}

export interface BacktestSplitMetrics {
  development: PerformanceMetrics;
  validation: PerformanceMetrics;
  outOfSample: PerformanceMetrics;
}

export interface BacktestRunSummary {
  runId: string;
  id: string;
  createdAt: string;
  inputHash: string;
  config: BacktestConfig;
  strategy: { id: string; name: string };
  metrics: PerformanceMetrics;
  verdict: BacktestVerdict;
  candleCount: number;
  dataProvenance?: BacktestDataProvenance;
  reproducibility?: { verified: boolean; reason?: string };
  warnings?: string[];
}

export interface BacktestDataProvenance {
  provider: ProviderInfo;
  requestedRange: { from: string; to: string };
  sourceRange: { from: string; to: string };
  selectedRange: { from: string | null; to: string | null };
  assessedAt: string;
  quality: DataQuality;
  proxy: boolean;
  proxyFor?: InstrumentSymbol;
  gaps: CandleGap[];
  completeness: {
    totalCandles: number;
    completeCandles: number;
    incompleteCandles: number;
    unspecifiedCandles: number;
    inProgressCandles: number;
  };
}

export interface BacktestDataset {
  version: 1;
  candles: Candle[];
  source: {
    instrument: InstrumentSymbol;
    timeframe: Timeframe;
    fetchedAt: string;
    cached: boolean;
    duplicatesRemoved: number;
    notes: string[];
  };
  provenance: BacktestDataProvenance;
  assessment: { warnings: string[]; unsuitable: boolean };
  digest: string;
}

export interface BacktestRunDetail extends BacktestRunSummary {
  engineVersion?: number;
  accountingVersion?: number;
  strategy: {
    id: string;
    name: string;
    implementationVersion?: string;
    warmupBars?: number;
  };
  assumptions?: {
    fillModel: string;
    instrument: {
      contractSize: number;
      pipSize: number;
      pricePrecision: number;
      minLot: number;
      maxLot: number;
      lotStep: number;
    };
  };
  dataProvenance?: BacktestDataProvenance;
  dataset?: BacktestDataset;
  trades: BacktestTrade[];
  equityCurve: EquityPoint[];
  warnings: string[];
  split: {
    development: { from: string; to: string };
    validation: { from: string; to: string };
    outOfSample: { from: string; to: string };
  };
  splitMetrics: BacktestSplitMetrics;
}

export interface BacktestRunRequest {
  instrument: InstrumentSymbol;
  timeframe: Timeframe;
  from: string;
  to: string;
  strategyId: string;
  initialEquity: number;
  riskPerTradePct: number;
  spreadPips: number;
  commissionPerLot: number;
  slippagePips: number;
  maxHoldBars: number;
}

export interface BacktestRunResponse {
  status: 'ok';
  data: BacktestRunDetail;
  timestamp: string;
}

export function useBacktestStrategies() {
  return useApi<{ strategies: BacktestStrategySummary[] }>(
    '/api/v1/backtests/strategies',
    { refreshInterval: 300_000 },
  );
}

export function useBacktestRuns(limit = 20) {
  return useApi<{ runs: BacktestRunSummary[]; total: number }>(
    `/api/v1/backtests?limit=${limit}`,
    { refreshInterval: 30_000 },
  );
}

export function useBacktestRun(runId: string | null) {
  return useApi<BacktestRunDetail>(
    runId ? `/api/v1/backtests/${encodeURIComponent(runId)}` : null,
  );
}
