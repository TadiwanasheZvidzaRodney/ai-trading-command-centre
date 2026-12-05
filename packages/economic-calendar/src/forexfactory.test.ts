import { describe, expect, it } from 'vitest';
import { parseForexFactory } from './forexfactory';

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
  {
    title: 'Annual Budget Release',
    country: 'GBP',
    date: '2026-10-28T08:30:00-04:00',
    impact: 'High',
    forecast: '',
    previous: '',
  },
  {
    title: 'RBA Assist Gov Jones Speaks',
    country: 'AUD',
    date: '2026-10-25T17:10:00-04:00',
    impact: 'Low',
    forecast: '',
    previous: '',
  },
  {
    title: 'Broken date',
    country: 'USD',
    date: 'not-a-date',
    impact: 'Low',
  },
];

describe('Forex Factory parser', () => {
  it('normalises supported events to UTC and sorts them', () => {
    const parsed = parseForexFactory(payload, '2026-10-29T12:00:00.000Z');
    expect(parsed.events).toHaveLength(3);
    expect(parsed.skipped).toBe(1);
    expect(parsed.events.map((event) => event.scheduledAt)).toEqual([
      '2026-10-28T12:30:00.000Z',
      '2026-10-28T18:00:00.000Z',
      '2026-10-30T07:29:00.000Z',
    ]);
  });

  it('maps currencies to instruments and impact labels', () => {
    const parsed = parseForexFactory(payload, '2026-10-29T12:00:00.000Z');
    const fed = parsed.events.find((event) => event.title === 'Federal Funds Rate');
    expect(fed).toMatchObject({
      currency: 'USD',
      impact: 'high',
      forecast: '4.00%',
      previous: '4.25%',
      actual: null,
      source: 'forexfactory',
    });
    expect(fed?.instruments).toEqual(['XAU/USD', 'EUR/USD', 'GBP/USD']);
    const euro = parsed.events.find((event) => event.currency === 'EUR');
    expect(euro?.instruments).toEqual(['EUR/USD']);
    expect(euro?.forecast).toBeNull();
  });

  it('preserves global events but marks their risk coverage as unverified', () => {
    const parsed = parseForexFactory(
      [
        {
          title: 'OPEC-JMMC Meetings',
          country: 'All',
          date: '2026-12-06T10:00:00Z',
          impact: 'Medium',
        },
      ],
      '2026-12-05T12:00:00.000Z',
    );

    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0]).toMatchObject({
      title: 'OPEC-JMMC Meetings',
      currency: 'ALL',
      country: 'WW',
      impact: 'medium',
      instruments: ['XAU/USD', 'EUR/USD', 'GBP/USD'],
      note: expect.stringContaining('global'),
    });
    expect(parsed.skipped).toBe(1);
  });

  it('counts malformed and unrecognized currency values instead of silently filtering them', () => {
    const rows = ['US D', 'US', 'USX', 'AUD'].map((country) => ({
      title: 'Release',
      country,
      date: '2026-10-28T14:00:00Z',
      impact: 'High',
    }));
    const parsed = parseForexFactory(rows, '2026-10-28T12:00:00Z');

    expect(parsed.events).toEqual([]);
    expect(parsed.skipped).toBe(3);
  });

  it('filters known unsupported calendar currencies without marking coverage incomplete', () => {
    const rows = ['AUD', 'CAD', 'CHF', 'CNY', 'JPY', 'NZD'].map((country) => ({
      title: 'Release',
      country,
      date: '2026-10-28T14:00:00Z',
      impact: 'High',
    }));
    const parsed = parseForexFactory(rows, '2026-10-28T12:00:00Z');

    expect(parsed.events).toEqual([]);
    expect(parsed.skipped).toBe(0);
  });

  it('rejects a non-array payload instead of inventing events', () => {
    expect(() => parseForexFactory({}, '2026-10-29T12:00:00.000Z')).toThrow(
      'Calendar response is not a JSON array',
    );
  });

  it('normalises offsets across a US daylight-saving change', () => {
    const parsed = parseForexFactory(
      [
        {
          title: 'Before DST ends',
          country: 'USD',
          date: '2026-10-30T03:29:00-04:00',
          impact: 'Low',
        },
        {
          title: 'After DST ends',
          country: 'USD',
          date: '2026-11-02T03:29:00-05:00',
          impact: 'Low',
        },
      ],
      '2026-11-02T12:00:00.000Z',
    );
    expect(parsed.events.map((event) => event.scheduledAt)).toEqual([
      '2026-10-30T07:29:00.000Z',
      '2026-11-02T08:29:00.000Z',
    ]);
  });

  it('marks supported events with unknown impact as incomplete risk data', () => {
    const parsed = parseForexFactory(
      [
        {
          title: 'Unclassified USD release',
          country: 'USD',
          date: '2026-10-28T14:00:00Z',
          impact: 'unexpected-label',
        },
      ],
      '2026-10-28T12:00:00.000Z',
    );

    expect(parsed.events[0]?.impact).toBe('unknown');
    expect(parsed.skipped).toBe(1);
  });
});
