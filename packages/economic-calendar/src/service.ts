import {
  ProviderHealthTracker,
  TtlCache,
  type CalendarFeed,
  type CalendarEvent,
  type Impact,
  type InstrumentSymbol,
} from '@atc/shared';
import { CalendarRateLimitError, fetchJson, type FetchJsonOptions } from './fetch';
import { parseForexFactory } from './forexfactory';
import {
  CALENDAR_PROVIDER,
  CALENDAR_SOURCE_URL,
  type CalendarLogger,
  type CalendarServiceOptions,
  type CalendarStore,
} from './types';

const PROVIDER_ID = 'forexfactory';
const DEFAULT_USER_AGENT = 'ATC/0.1 (personal trading research; calendar reference only)';
const DAY_MS = 86_400_000;
const MAX_CALENDAR_AGE_MS = 60 * 60_000;
const MIN_RATE_LIMIT_COOLDOWN_MS = 60_000;
const MAX_DATE_MS = 8_640_000_000_000_000;

export interface CalendarQuery {
  from?: string;
  to?: string;
  impact?: Impact;
  instrument?: InstrumentSymbol;
  limit?: number;
  force?: boolean;
}

function weekWindow(now: Date): { start: Date; end: Date } {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - now.getUTCDay()),
  );
  return { start, end: new Date(start.getTime() + 7 * DAY_MS) };
}

function rateLimitRetryAt(retryAfter: string | null, now: number): number {
  const value = retryAfter?.trim() ?? '';
  const specified = /^\d+$/.test(value) ? now + Number(value) * 1_000 : Date.parse(value);
  const retryAt = Number.isNaN(specified) ? now : specified;
  return Math.min(MAX_DATE_MS, Math.max(now + MIN_RATE_LIMIT_COOLDOWN_MS, retryAt));
}

export class CalendarService {
  private readonly ttlMs: number;
  private readonly cache = new TtlCache<CalendarFeed>();
  private readonly health: ProviderHealthTracker;
  private readonly store: CalendarStore | undefined;
  private readonly logger: CalendarLogger | undefined;
  private readonly context: FetchJsonOptions;
  private readonly now: () => Date;
  private refreshInFlight: Promise<CalendarFeed> | null = null;
  private rateLimitUntil = 0;

  constructor(options: CalendarServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.ttlMs = options.env.CALENDAR_POLL_MINUTES * 60_000;
    this.store = options.store;
    this.logger = options.logger;
    this.context = {
      fetch: options.fetch ?? fetch,
      timeoutMs: options.timeoutMs ?? 10_000,
      retries: options.retries ?? 1,
      userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
    };
    this.health = new ProviderHealthTracker({ now: this.now });
    this.health.register({
      providerId: PROVIDER_ID,
      displayName: CALENDAR_PROVIDER.displayName,
      category: 'calendar',
      configured: true,
      quality: CALENDAR_PROVIDER.quality,
      note: CALENDAR_PROVIDER.note,
    });
  }

  getProviderInfo() {
    return { ...CALENDAR_PROVIDER, url: CALENDAR_SOURCE_URL };
  }

  getProviderHealth() {
    return this.health.list();
  }

  async getCalendar(query: CalendarQuery = {}): Promise<CalendarFeed> {
    const now = this.now().getTime();
    let feed = this.cache.get('feed', now);
    let cached = true;
    if (!feed || query.force) {
      feed = await this.refresh();
      cached = feed.cached;
    }

    const fetchedAt = Date.parse(feed.fetchedAt);
    const ageMs = this.now().getTime() - fetchedAt;
    if (!Number.isFinite(fetchedAt) || ageMs < 0 || ageMs > MAX_CALENDAR_AGE_MS) {
      const age =
        Number.isFinite(ageMs) && ageMs >= 0 ? ` (${Math.ceil(ageMs / 60_000)} minutes old)` : '';
      const message = `Calendar feed is stale${age}; the 60 minute event-risk freshness limit was exceeded.`;
      this.health.recordFailure(PROVIDER_ID, new Error(message));
      feed = {
        ...feed,
        error: feed.error ?? message,
        notes: [
          ...feed.notes,
          message,
          'Event-risk coverage is unavailable until a fresh calendar response is fetched.',
        ],
      };
    }

    const limit = Math.max(1, Math.min(500, query.limit ?? 100));
    const from = query.from ? Date.parse(query.from) : Number.NEGATIVE_INFINITY;
    const to = query.to ? Date.parse(query.to) : Number.POSITIVE_INFINITY;
    const events = feed.events
      .filter((event) => {
        const scheduled = Date.parse(event.scheduledAt);
        return scheduled >= from && scheduled <= to;
      })
      .filter((event) => !query.impact || event.impact === query.impact)
      .filter((event) => !query.instrument || event.instruments.includes(query.instrument))
      .slice(0, limit);

    return { ...feed, events, cached };
  }

  async refresh(): Promise<CalendarFeed> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const now = this.now().getTime();
    const cached = this.cache.get('feed', now);
    if (now < this.rateLimitUntil && cached) return { ...cached, cached: true };

    const request = this.refreshFeed();
    this.refreshInFlight = request;
    try {
      return await request;
    } finally {
      this.refreshInFlight = null;
    }
  }

  private async refreshFeed(): Promise<CalendarFeed> {
    const now = this.now();
    const fetchedAt = now.toISOString();
    const { start, end } = weekWindow(now);

    try {
      const result = await fetchJson<unknown>(CALENDAR_SOURCE_URL, this.context);
      const parsed = parseForexFactory(result.data, fetchedAt);
      const events = parsed.events.filter((event) => {
        const scheduled = Date.parse(event.scheduledAt);
        return scheduled >= start.getTime() && scheduled < end.getTime();
      });
      const error =
        parsed.skipped > 0
          ? `Calendar feed incomplete: ${parsed.skipped} row(s) require classification or verification; event-risk coverage is unavailable.`
          : events.length === 0
            ? 'Calendar feed has no supported events; current-week coverage cannot be verified.'
            : null;
      if (error) {
        this.health.recordFailure(PROVIDER_ID, new Error(error));
      } else {
        this.health.recordSuccess(
          PROVIDER_ID,
          result.latencyMs,
          `Current-week calendar fetched; ${events.length} relevant event(s).`,
        );
      }

      const feed: CalendarFeed = {
        events,
        provider: this.getProviderInfo(),
        weekStart: start.toISOString(),
        weekEnd: end.toISOString(),
        fetchedAt,
        cached: false,
        skippedCount: parsed.skipped,
        error,
        notes: [
          'Unofficial community mirror of Forex Factory data.',
          'Current week only; no actual values are provided.',
          'A clean parse is not proof of complete source coverage.',
          'Verify high-impact events against the primary statistical agency before trading.',
          ...(error
            ? [
                'Calendar event-risk coverage is unavailable until the feed passes integrity checks.',
              ]
            : []),
        ],
      };
      if (!error) await this.persist(events);
      this.cache.set('feed', feed, this.ttlMs, this.now().getTime());
      return feed;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Calendar request failed';
      const receivedAt = this.now().getTime();
      const retryAt =
        error instanceof CalendarRateLimitError
          ? rateLimitRetryAt(error.retryAfter, receivedAt)
          : null;
      if (retryAt !== null) this.rateLimitUntil = retryAt;
      this.health.recordFailure(PROVIDER_ID, error);
      this.logger?.warn({ error: message }, 'Calendar refresh failed');
      const feed: CalendarFeed = {
        events: [],
        provider: this.getProviderInfo(),
        weekStart: start.toISOString(),
        weekEnd: end.toISOString(),
        fetchedAt,
        cached: false,
        skippedCount: 0,
        error:
          retryAt === null
            ? `${message}. No calendar events were fabricated.`
            : `${message}. Retry after ${new Date(retryAt).toISOString()}. No calendar events were fabricated.`,
        notes: [
          'The calendar provider failed. No placeholder events were generated.',
          'Check /health/providers and retry before relying on this week view.',
        ],
      };
      this.cache.set(
        'feed',
        feed,
        retryAt === null ? this.ttlMs : retryAt - receivedAt,
        receivedAt,
      );
      return feed;
    }
  }

  private async persist(events: CalendarEvent[]): Promise<void> {
    if (!this.store) return;
    try {
      await this.store.save(events);
    } catch (error) {
      this.logger?.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'Could not persist calendar events',
      );
    }
  }
}
