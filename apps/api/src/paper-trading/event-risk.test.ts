import { createEnv } from '@atc/config';
import { CalendarService } from '@atc/economic-calendar';
import { DEFAULT_RISK_CONFIG, type CalendarFeed } from '@atc/shared';
import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { evaluateRisk } from './risk-gate.js';
import { PaperTradingService } from './service.js';

const now = new Date('2026-11-30T12:00:00.000Z');
const weekStart = '2026-11-29T00:00:00.000Z';
const weekEnd = '2026-12-06T00:00:00.000Z';

function feed(overrides: Partial<CalendarFeed> = {}): CalendarFeed {
  return {
    events: [
      {
        id: 'event-1',
        externalId: 'event-1',
        title: 'Low-impact USD release',
        currency: 'USD',
        country: 'USD',
        impact: 'low',
        scheduledAt: '2026-12-01T12:00:00.000Z',
        forecast: null,
        previous: null,
        actual: null,
        source: 'forexfactory',
        fetchedAt: now.toISOString(),
        instruments: ['EUR/USD'],
      },
    ],
    provider: {
      id: 'forexfactory',
      displayName: 'Forex Factory community calendar',
      quality: 'reference',
      note: 'unofficial',
    },
    weekStart,
    weekEnd,
    fetchedAt: now.toISOString(),
    cached: false,
    skippedCount: 0,
    error: null,
    notes: [],
    ...overrides,
  };
}

function service(
  calendarFeed: CalendarFeed,
  at = now,
  calendarOverride?: CalendarService,
): PaperTradingService {
  const calendar =
    calendarOverride ??
    ({
      getCalendar: async () => calendarFeed,
    } as unknown as CalendarService);
  return new PaperTradingService({
    db: {} as Db,
    env: createEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://localhost:27017',
      SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
      AUTH_MODE: 'disabled',
      LIVE_TRADING_ENABLED: 'false',
      ENABLE_SCHEDULER: 'false',
    }),
    calendar,
    now: () => at,
  });
}

describe('PaperTradingService.eventRisk', () => {
  it('reports available with no relevant upcoming high-impact event in a healthy feed', async () => {
    const lowEvent = feed().events[0]!;
    const assessment = await service(
      feed({
        events: [
          lowEvent,
          {
            ...lowEvent,
            id: 'gbp-event',
            currency: 'GBP',
            country: 'GBP',
            impact: 'high',
            scheduledAt: '2026-11-30T12:10:00.000Z',
            instruments: ['GBP/USD'],
          },
          {
            ...lowEvent,
            id: 'past-usd-event',
            impact: 'high',
            scheduledAt: '2026-11-30T11:50:00.000Z',
          },
        ],
      }),
    ).eventRisk('EUR/USD');
    expect(assessment).toEqual({ available: true, minutesUntilNext: null });
  });

  it('reports a relevant upcoming high-impact event and the risk gate rejects the blackout', async () => {
    const lowEvent = feed().events[0]!;
    const assessment = await service(
      feed({
        events: [
          lowEvent,
          {
            ...lowEvent,
            id: 'high-impact',
            impact: 'high',
            scheduledAt: '2026-11-30T12:10:00.000Z',
          },
        ],
      }),
    ).eventRisk('EUR/USD');
    expect(assessment).toEqual({ available: true, minutesUntilNext: 10 });
    const risk = evaluateRisk({
      instrument: 'EUR/USD',
      side: 'buy',
      entry: 1.05,
      stop: 1.04,
      target: 1.065,
      quantityLots: 0.1,
      equity: 10_000,
      dailyPnL: 0,
      openPositions: [],
      openOrders: [],
      spreadPips: 1,
      nextHighImpactMinutes: assessment.minutesUntilNext,
      eventDataAvailable: assessment.available,
      killSwitch: { enabled: false },
      riskConfig: DEFAULT_RISK_CONFIG,
    });
    expect(risk.code).toBe('EVENT_BLACKOUT');
    expect(risk.approved).toBe(false);
  });

  it('fails closed on a global event whose timing or relevance is not verified', async () => {
    const calendar = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now: () => now,
      fetch: (async () =>
        new Response(
          JSON.stringify([
            {
              title: 'Global policy event',
              country: 'All',
              date: '2026-11-30T12:10:00.000Z',
              impact: 'High',
            },
          ]),
          { status: 200 },
        )) as typeof fetch,
    });
    const paper = service(feed(), now, calendar);

    const assessments = await Promise.all(
      (['EUR/USD', 'GBP/USD', 'XAU/USD'] as const).map((instrument) =>
        paper.eventRisk(instrument),
      ),
    );

    expect(assessments).toEqual([
      { available: false, minutesUntilNext: null },
      { available: false, minutesUntilNext: null },
      { available: false, minutesUntilNext: null },
    ]);
    const risk = evaluateRisk({
      instrument: 'EUR/USD',
      side: 'buy',
      entry: 1.05,
      stop: 1.04,
      target: 1.065,
      quantityLots: 0.1,
      equity: 10_000,
      dailyPnL: 0,
      openPositions: [],
      openOrders: [],
      spreadPips: 1,
      nextHighImpactMinutes: assessments[0]!.minutesUntilNext,
      eventDataAvailable: assessments[0]!.available,
      killSwitch: { enabled: false },
      riskConfig: DEFAULT_RISK_CONFIG,
    });
    expect(risk).toMatchObject({ approved: false, code: 'EVENT_DATA_UNAVAILABLE' });
  });

  it('blocks risk when the real calendar parser encounters a malformed currency alongside valid events', async () => {
    const calendar = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now: () => now,
      fetch: (async () =>
        new Response(
          JSON.stringify([
            {
              title: 'Known low event',
              country: 'USD',
              date: '2026-12-01T12:00:00Z',
              impact: 'Low',
            },
            {
              title: 'Ambiguous event',
              country: 'US D',
              date: '2026-11-30T12:10:00Z',
              impact: 'High',
            },
            {
              title: 'Australian event',
              country: 'AUD',
              date: '2026-12-01T12:00:00Z',
              impact: 'Low',
            },
          ]),
          { status: 200 },
        )) as typeof fetch,
    });

    const assessment = await service(feed(), now, calendar).eventRisk('EUR/USD');
    expect(assessment).toEqual({ available: false, minutesUntilNext: null });
    const result = await calendar.getCalendar();
    expect(result.skippedCount).toBe(1);
    expect(result.error).toContain('incomplete');
  });

  it('blocks risk after a rate-limited refresh rather than trusting an earlier feed', async () => {
    let calls = 0;
    const calendar = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now: () => now,
      fetch: (async () => {
        calls += 1;
        if (calls === 2) {
          return new Response('rate limited', { status: 429, headers: { 'Retry-After': '120' } });
        }
        return new Response(
          JSON.stringify([
            {
              title: 'Low-impact USD release',
              country: 'USD',
              date: '2026-12-01T12:00:00Z',
              impact: 'Low',
            },
          ]),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    const paper = service(feed(), now, calendar);

    expect(await paper.eventRisk('EUR/USD')).toEqual({ available: true, minutesUntilNext: null });
    expect((await calendar.getCalendar({ force: true })).error).toEqual(
      expect.stringContaining('HTTP 429'),
    );
    expect(await paper.eventRisk('EUR/USD')).toEqual({ available: false, minutesUntilNext: null });
    expect(calls).toBe(2);
  });

  it('does not interpret an empty feed as verified no-event coverage', async () => {
    const assessment = await service(feed({ events: [] })).eventRisk('EUR/USD');
    expect(assessment).toEqual({ available: false, minutesUntilNext: null });
  });

  it('rejects feed coverage with skipped rows', async () => {
    const assessment = await service(feed({ skippedCount: 1 })).eventRisk('EUR/USD');
    expect(assessment.available).toBe(false);
  });

  it('rejects feed coverage with malformed fetch metadata', async () => {
    const assessment = await service(feed({ fetchedAt: 'not-a-timestamp' })).eventRisk('EUR/USD');
    expect(assessment.available).toBe(false);
  });

  it('rejects feed coverage that does not match the current UTC week', async () => {
    const assessment = await service(feed({ weekStart: '2026-11-22T00:00:00.000Z' })).eventRisk(
      'EUR/USD',
    );
    expect(assessment.available).toBe(false);
  });

  it('rejects coverage when the inclusive horizon ends exactly at the exclusive week end', async () => {
    const saturday = new Date('2026-12-05T00:00:00.000Z');
    const assessment = await service(feed(), saturday).eventRisk('EUR/USD');
    expect(assessment).toEqual({ available: false, minutesUntilNext: null });
  });

  it('accepts a feed passing checks when the horizon ends just before the week end', async () => {
    const beforeSaturday = new Date('2026-12-04T23:59:59.999Z');
    const assessment = await service(feed(), beforeSaturday).eventRisk('EUR/USD');
    expect(assessment).toEqual({ available: true, minutesUntilNext: null });
  });

  it('rejects an absence assertion when the current-week feed ends before the assessment horizon', async () => {
    const sundayEvening = new Date('2026-12-06T12:00:00.000Z');
    const assessment = await service(
      feed({ weekEnd: '2026-12-06T00:00:00.000Z' }),
      sundayEvening,
    ).eventRisk('EUR/USD');
    expect(assessment).toEqual({ available: false, minutesUntilNext: null });
  });
});
