import { z } from 'zod';

export const AnalysisRequestSchema = z.object({
  instrument: z.string().min(1, 'Instrument required'),
  timeframe: z.string().min(1, 'Timeframe required'),
  lookback: z.number().int().positive('Lookback must be positive'),
  model: z.enum(['gemini', 'ollama', 'openai-compatible', 'auto']).optional().default('auto'),
  temperature: z.number().min(0).max(2).optional().default(0.7),
  include_history: z.boolean().optional().default(false),
});

export type AnalysisRequest = z.infer<typeof AnalysisRequestSchema>;

export const EvidenceSchema = z.object({
  instrument: z.string(),
  timeframe: z.string(),
  lookback: z.number(),
  candle_count: z.number(),
  latest_candle_time: z.string().datetime(),
  indicators_used: z.array(z.string()),
  patterns_detected: z.array(
    z.object({
      type: z.string(),
      confidence: z.number().min(0).max(1),
      candle_index: z.number(),
    }),
  ),
  quote: z.object({
    bid: z.number().positive().nullable(),
    ask: z.number().positive().nullable(),
    mid: z.number().positive(),
    spread: z.number().nonnegative().nullable(),
    fetched_at: z.string().datetime(),
    observed_at: z.string().datetime().optional(),
    provider: z.string().optional(),
    quality: z.enum(['live', 'delayed', 'reference', 'proxy']).optional(),
    age_seconds: z.number().nonnegative().optional(),
    stale: z.boolean().optional(),
    proxy: z.boolean().optional(),
  }),
  structure: z.object({
    trend: z.enum(['uptrend', 'downtrend', 'range']),
    trend_strength: z.number().min(0).max(1),
    resistance_levels: z.array(
      z.object({
        price: z.number().positive(),
        touches: z.number().int().nonnegative(),
        recent_bounce: z.string().optional(),
      }),
    ),
    support_levels: z.array(
      z.object({
        price: z.number().positive(),
        touches: z.number().int().nonnegative(),
        recent_bounce: z.string().optional(),
      }),
    ),
  }),
  macro_events: z.array(
    z.object({
      event: z.string(),
      time: z.string().datetime(),
      impact: z.enum(['high', 'medium', 'low']),
      hours_until: z.number(),
    }),
  ),
  recent_news_themes: z.array(z.string()),
  snapshot: z
    .object({
      id: z.string(),
      input_hash: z.string(),
      as_of: z.string().datetime(),
      provider: z.string(),
      quality: z.string(),
      proxy: z.boolean(),
      closed_only: z.literal(true),
      limitations: z.array(z.string()),
    })
    .optional(),
  indicator_values: z
    .record(
      z.string(),
      z.union([z.number().finite(), z.record(z.string(), z.number().finite().nullable())]),
    )
    .optional(),
  source_status: z
    .object({
      calendar: z.enum(['available', 'unavailable']),
      news: z.enum(['available', 'unavailable']),
    })
    .optional(),
  evidence_strength: z
    .object({
      version: z.literal(1),
      level: z.enum(['high', 'medium', 'low']),
      direction: z.enum(['bullish', 'bearish', 'neutral']),
      supporting: z.array(z.string()),
      conflicting: z.array(z.string()),
      limitations: z.array(z.string()),
    })
    .optional(),
});

export type Evidence = z.infer<typeof EvidenceSchema>;

export const AnalysisReportSchema = z.object({
  report: z.string(),
  model: z.string().nullable(),
  model_version: z.string().optional(),
  temperature: z.number().min(0).max(2),
  generated_at: z.string().datetime(),
  inference_time_ms: z.number().nonnegative(),
  input_hash: z.string(),
  fallback: z.boolean().optional().default(false),
  fallback_reason: z.string().optional(),
  evidence: EvidenceSchema,
});

export type AnalysisReport = z.infer<typeof AnalysisReportSchema>;

export interface AIProvider {
  name: string;
  readonly modelVersion?: string;
  available(): Promise<boolean>;
  analyze(prompt: string, temperature: number): Promise<string>;
  healthCheck(): Promise<HealthCheckResult>;
}

export interface HealthCheckResult {
  status: 'ok' | 'error';
  latencyMs: number;
  message?: string;
}

export interface ProviderConfig {
  /**
   * When set, only the selected provider is registered. Legacy callers that
   * omit this field keep the original behaviour (Gemini when a key is present,
   * plus Ollama).
   */
  provider?: 'disabled' | 'ollama' | 'gemini' | 'openai-compatible';
  geminiApiKey?: string;
  geminiModel?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  timeoutMs?: number;
}
