import { describe, expect, it } from 'vitest';
import { CalendarService } from './service';

const payload = [
  {
    title: 'Federal Funds Rate',
    country: 'USD',
    date: '2026-10-28T14:00:00-04:00',
    impact: 'High',
    forecast: '4.00%',
    previous: '4.25%',
  },
  {
    title: 'German Prelim CPI m/m',
    country: 'EUR',
    date: '2026-10-30T03:29:00-04:00',
    impact: 'Medium',
    forecast: '',
    previous: '0.2%',
  },
];

const now = () => new Date('2026-10-29T12:00:00.000Z');

function fakeFetch(handler: () => Response): typeof fetch {
  return (async () => handler()) as typeof fetch;
}

describe('CalendarService', () => {
  it('fetches the current week, normalises UTC and reports success', async () => {
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now,
      fetch: fakeFetch(() => new Response(JSON.stringify(payload), { status: 200 })),
    });

    const feed = await service.getCalendar();
    expect(feed.weekStart).toBe('2026-10-25T00:00:00.000Z');
    expect(feed.weekEnd).toBe('2026-11-01T00:00:00.000Z');
    expect(feed.events).toHaveLength(2);
    expect(feed.error).toBeNull();
    expect(service.getProviderHealth()[0]?.status).toBe('ok');
  });

  it('filters by impact and instrument', async () => {
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now,
      fetch: fakeFetch(() => new Response(JSON.stringify(payload), { status: 200 })),
    });

    const high = await service.getCalendar({ impact: 'high' });
    expect(high.events).toHaveLength(1);
    expect(high.events[0]?.title).toBe('Federal Funds Rate');

    const euro = await service.getCalendar({ instrument: 'EUR/USD', impact: 'medium' });
    expect(euro.events).toHaveLength(1);
    expect(euro.events[0]?.currency).toBe('EUR');
  });

  it('returns a visible error and no events when the provider fails', async () => {
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now,
      fetch: fakeFetch(() => new Response('unavailable', { status: 503 })),
    });

    const feed = await service.getCalendar();
    expect(feed.events).toHaveLength(0);
    expect(feed.error).toContain('No calendar events were fabricated');
    expect(service.getProviderHealth()[0]?.status).toBe('error');
  });

  it('marks an empty successful response unavailable rather than event-free', async () => {
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now,
      fetch: fakeFetch(() => new Response('[]', { status: 200 })),
    });

    const feed = await service.getCalendar();
    expect(feed.events).toHaveLength(0);
    expect(feed.error).toContain('coverage');
    expect(service.getProviderHealth()[0]?.status).toBe('error');
  });

  it('surfaces skipped malformed rows as incomplete feed coverage', async () => {
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now,
      fetch: fakeFetch(
        () =>
          new Response(
            JSON.stringify([...payload, { title: 'Unparseable announcement', country: 'USD' }]),
            { status: 200 },
          ),
      ),
    });

    const feed = await service.getCalendar();
    expect(feed.events).toHaveLength(2);
    expect(feed.skippedCount).toBe(1);
    expect(feed.error).toContain('incomplete');
  });

  it('fails closed on unknown event impact instead of presenting the cached week as complete', async () => {
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now,
      fetch: fakeFetch(
        () =>
          new Response(
            JSON.stringify([
              ...payload,
              {
                title: 'Unclassified USD release',
                country: 'USD',
                date: '2026-10-30T14:00:00Z',
                impact: 'new-provider-label',
              },
            ]),
            { status: 200 },
          ),
      ),
    });

    const feed = await service.getCalendar();

    expect(feed.events.find((event) => event.title === 'Unclassified USD release')?.impact).toBe(
      'unknown',
    );
    expect(feed.skippedCount).toBe(1);
    expect(feed.error).toContain('incomplete');
  });

  it('caches the feed between requests', async () => {
    let calls = 0;
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 60 },
      now,
      fetch: fakeFetch(() => {
        calls += 1;
        return new Response(JSON.stringify(payload), { status: 200 });
      }),
    });

    const first = await service.getCalendar();
    expect(first.cached).toBe(false);
    const second = await service.getCalendar();
    expect(second.cached).toBe(true);
    expect(calls).toBe(1);
  });

  it('marks cached calendar coverage stale after the event-risk freshness limit', async () => {
    let time = Date.parse('2026-10-29T12:00:00.000Z');
    let calls = 0;
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 120 },
      now: () => new Date(time),
      fetch: fakeFetch(() => {
        calls += 1;
        return new Response(JSON.stringify(payload), { status: 200 });
      }),
    });

    expect((await service.getCalendar()).error).toBeNull();
    time += 61 * 60_000;
    const stale = await service.getCalendar();

    expect(stale.cached).toBe(true);
    expect(stale.error).toContain('stale');
    expect(stale.notes.join(' ')).toContain('60 minute');
    expect(calls).toBe(1);
    expect(service.getProviderHealth()[0]?.status).toBe('error');
  });

  it.each(['120', 'Thu, 29 Oct 2026 12:02:00 GMT'])(
    'respects Retry-After %s without immediate retries or forced-refresh bypass',
    async (retryAfter) => {
      let time = Date.parse('2026-10-29T12:00:00.000Z');
      let calls = 0;
      const service = new CalendarService({
        env: { CALENDAR_POLL_MINUTES: 60 },
        now: () => new Date(time),
        fetch: fakeFetch(() => {
          calls += 1;
          return calls === 1
            ? new Response('rate limited', { status: 429, headers: { 'Retry-After': retryAfter } })
            : new Response(JSON.stringify(payload), { status: 200 });
        }),
      });

      const first = await service.getCalendar();
      expect(first.error).toEqual(expect.stringContaining('HTTP 429'));
      expect(first.events).toEqual([]);
      expect(calls).toBe(1);

      time += 119_999;
      const blocked = await service.getCalendar({ force: true });
      expect(blocked.error).toEqual(expect.stringContaining('HTTP 429'));
      expect(calls).toBe(1);

      time += 1;
      const recovered = await service.getCalendar();
      expect(recovered.error).toBeNull();
      expect(recovered.events).toHaveLength(2);
      expect(calls).toBe(2);
    },
  );

  it.each([null, 'not-a-delay'])(
    'uses a minimum cooldown for an absent or invalid Retry-After (%s)',
    async (retryAfter) => {
      let time = Date.parse('2026-10-29T12:00:00.000Z');
      let calls = 0;
      const service = new CalendarService({
        env: { CALENDAR_POLL_MINUTES: 60 },
        now: () => new Date(time),
        fetch: fakeFetch(() => {
          calls += 1;
          return calls === 1
            ? new Response('rate limited', {
                status: 429,
                headers: retryAfter === null ? {} : { 'Retry-After': retryAfter },
              })
            : new Response(JSON.stringify(payload), { status: 200 });
        }),
      });

      expect((await service.getCalendar()).error).toEqual(expect.stringContaining('HTTP 429'));
      time += 59_999;
      expect((await service.getCalendar({ force: true })).error).toEqual(
        expect.stringContaining('HTTP 429'),
      );
      expect(calls).toBe(1);
      time += 1;
      expect((await service.getCalendar()).error).toBeNull();
      expect(calls).toBe(2);
    },
  );

  it('keeps rate limits longer than the normal cache lifetime', async () => {
    let time = Date.parse('2026-10-29T12:00:00.000Z');
    let calls = 0;
    const service = new CalendarService({
      env: { CALENDAR_POLL_MINUTES: 1 },
      now: () => new Date(time),
      fetch: fakeFetch(() => {
        calls += 1;
        return calls === 1
          ? new Response('rate limited', { status: 429, headers: { 'Retry-After': '180' } })
          : new Response(JSON.stringify(payload), { status: 200 });
      }),
    });

    expect((await service.getCalendar()).error).toEqual(expect.stringContaining('HTTP 429'));
    time += 60_000;
    expect((await service.getCalendar()).error).toEqual(expect.stringContaining('HTTP 429'));
    expect((await service.getCalendar({ force: true })).error).toEqual(
      expect.stringContaining('HTTP 429'),
    );
    expect(calls).toBe(1);
    time += 120_000;
    expect((await service.getCalendar()).error).toBeNull();
    expect(calls).toBe(2);
  });

  it('coalesces concurrent cold-cache and forced calendar refreshes', async () => {
    let calls = 0;
    const resolvers: Array<() => void> = [];
    const fetch = (async () => {
      calls += 1;
      return new Promise<Response>((resolve) => {
        resolvers.push(() => resolve(new Response(JSON.stringify(payload), { status: 200 })));
      });
    }) as typeof globalThis.fetch;
    const service = new CalendarService({ env: { CALENDAR_POLL_MINUTES: 60 }, now, fetch });

    const first = service.getCalendar();
    const second = service.getCalendar({ force: true });
    resolvers.forEach((resolve) => resolve());
    const feeds = await Promise.all([first, second]);

    expect(feeds.map((feed) => feed.events.length)).toEqual([2, 2]);
    expect(calls).toBe(1);
  });
});
