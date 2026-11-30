import { quoteSchema } from './schemas';
import type { InstrumentSymbol, Quote } from './types';

export const PAPER_QUOTE_MAX_AGE_SECONDS = 120;
export const MAX_QUOTE_CLOCK_SKEW_MS = 5000;

export type PaperQuoteAssessment =
  | { ok: true; quote: Quote; ageSeconds: number }
  | { ok: false; reason: string };

/** Research-grade reference quotes may simulate fills; proxy/delayed/unknown data may not. */
export function assessPaperQuote(
  value: unknown, instrument: InstrumentSymbol, now: Date,
): PaperQuoteAssessment {
  const parsed = quoteSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reason: 'Quote metadata or prices are missing/invalid' };
  const quote = parsed.data;
  if (quote.instrument !== instrument) return { ok: false, reason: 'Quote instrument mismatch' };
  if (quote.bid === null || quote.ask === null || quote.ask < quote.bid) {
    return { ok: false, reason: 'A non-inverted bid/ask pair is required' };
  }
  if (quote.proxy || quote.proxyFor || quote.quality === 'proxy' ||
      quote.provider.quality === 'proxy' || quote.quality === 'delayed' ||
      quote.provider.quality === 'delayed' || (quote.provider.delaySeconds ?? 0) > 0) {
    return { ok: false, reason: 'Proxy or delayed quotes cannot price a paper execution' };
  }
  const observed = Date.parse(quote.observedAt);
  const fetched = Date.parse(quote.fetchedAt);
  const at = now.getTime();
  if (observed > at + MAX_QUOTE_CLOCK_SKEW_MS || fetched > at + MAX_QUOTE_CLOCK_SKEW_MS ||
      observed > fetched + MAX_QUOTE_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'Quote timestamps are in the future or inconsistent' };
  }
  const ageSeconds = Math.max(0, (at - observed) / 1000);
  if (quote.stale || ageSeconds > PAPER_QUOTE_MAX_AGE_SECONDS ||
      (at - fetched) / 1000 > PAPER_QUOTE_MAX_AGE_SECONDS) {
    return { ok: false, reason: 'Quote is stale; refresh the market data source' };
  }
  const tolerance = Math.max(1e-9, quote.mid * 1e-9);
  if (Math.abs(quote.mid - (quote.bid + quote.ask) / 2) > tolerance ||
      quote.spread === null || Math.abs(quote.spread - (quote.ask - quote.bid)) > tolerance) {
    return { ok: false, reason: 'Quote midpoint/spread is inconsistent with bid/ask' };
  }
  return { ok: true, quote: { ...quote, ageSeconds: Math.floor(ageSeconds) }, ageSeconds };
}
