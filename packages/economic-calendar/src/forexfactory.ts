import { stableHash, type CalendarEvent, type Impact, type InstrumentSymbol } from '@atc/shared';
import { CALENDAR_PAGE_URL } from './types';

const SUPPORTED_CURRENCIES = new Set(['USD', 'EUR', 'GBP']);
const GLOBAL_CURRENCY = 'ALL';
const GLOBAL_INSTRUMENTS: InstrumentSymbol[] = ['XAU/USD', 'EUR/USD', 'GBP/USD'];
// These recognized currencies have no direct mapping under the supported-instrument policy.
const UNSUPPORTED_CURRENCIES = new Set(['AUD', 'CAD', 'CHF', 'CNY', 'JPY', 'NZD']);

const CURRENCY_INSTRUMENTS: Record<string, InstrumentSymbol[]> = {
  USD: ['XAU/USD', 'EUR/USD', 'GBP/USD'],
  EUR: ['EUR/USD'],
  GBP: ['GBP/USD'],
};

const IMPACT_MAP: Record<string, Impact> = {
  high: 'high',
  medium: 'medium',
  low: 'low',
  holiday: 'holiday',
  'non-economic': 'unknown',
};

export interface ParsedCalendar {
  events: CalendarEvent[];
  skipped: number;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normaliseImpact(value: unknown): Impact {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return IMPACT_MAP[raw] ?? 'unknown';
}

/**
 * Parse the Forex Factory community JSON mirror. Only USD, EUR, GBP and explicit
 * global ("All") events are surfaced. Global rows are mapped conservatively to
 * all supported instruments, but remain unverified for event-risk coverage.
 * Unrecognized currency values and malformed relevant rows also count as skips.
 */
export function parseForexFactory(payload: unknown, fetchedAt: string): ParsedCalendar {
  if (!Array.isArray(payload)) {
    throw new Error('Calendar response is not a JSON array');
  }

  const events: CalendarEvent[] = [];
  let skipped = 0;

  for (const row of payload) {
    if (!row || typeof row !== 'object') {
      skipped += 1;
      continue;
    }
    const record = row as Record<string, unknown>;
    const currency = text(record.country)?.toUpperCase();
    if (currency && UNSUPPORTED_CURRENCIES.has(currency)) continue;
    const global = currency === GLOBAL_CURRENCY;
    if (!currency || (!SUPPORTED_CURRENCIES.has(currency) && !global)) {
      skipped += 1;
      continue;
    }

    const title = text(record.title);
    const rawDate = text(record.date);
    if (!title || !rawDate) {
      skipped += 1;
      continue;
    }
    const parsed = Date.parse(rawDate);
    if (Number.isNaN(parsed)) {
      skipped += 1;
      continue;
    }

    const scheduledAt = new Date(parsed).toISOString();
    const impact = normaliseImpact(record.impact);
    // The source renders the observed global rows as all-day with masked times.
    // Keep them visible, but do not claim their timing/relevance is risk-verified.
    if (global || impact === 'unknown') skipped += 1;
    const externalId = stableHash(`${title}|${currency}|${scheduledAt}|${impact}`);
    events.push({
      id: `cal_${externalId}`,
      externalId,
      title,
      currency,
      country: global ? 'WW' : currency,
      impact,
      scheduledAt,
      forecast: text(record.forecast),
      previous: text(record.previous),
      actual: text(record.actual),
      source: 'forexfactory',
      sourceUrl: CALENDAR_PAGE_URL,
      fetchedAt,
      instruments: global ? [...GLOBAL_INSTRUMENTS] : (CURRENCY_INSTRUMENTS[currency] ?? []),
      note: global
        ? 'Forex Factory labels this event global (currency All); mapped conservatively to all supported instruments. Verify timing and relevance before trading.'
        : 'Community mirror of Forex Factory data. Current week only; no actual values.',
    });
  }

  events.sort((left, right) => left.scheduledAt.localeCompare(right.scheduledAt));
  return { events, skipped };
}
