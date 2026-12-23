import { it, expect } from 'vitest';
import { sessions } from './Sessions';
import { news } from './Notifications';
import { summary } from './mt5/Challenge';
import { geometry } from './mt5/annotations';

it('resolves each session independently around DST and weekends', () => {
  const hours = (date: string) => sessions(Date.parse(date + 'T13:00:00Z')).map((r) => r.hours);
  expect(hours('2026-01-06')).toEqual(['10:00–19:00', '15:00–00:00']);
  expect(hours('2026-03-16')).toEqual(['10:00–19:00', '14:00–23:00']);
  expect(hours('2026-07-06')).toEqual(['09:00–18:00', '14:00–23:00']);
  const weekend = sessions(Date.parse('2026-03-07T13:00:00Z'));
  expect(weekend.every((r) => !r.active)).toBe(true);
  expect(weekend[1]?.open).toBe(Date.parse('2026-03-09T12:00:00Z'));
  expect(sessions(Date.parse('2026-07-06T12:00:00Z')).every((r) => r.active)).toBe(true);
});
it('warns again at blackout and expires after the configured interval', () => {
  const feed = {
    minutes: 15,
    incomplete: false,
    events: [{ id: 'a', time: 5000, title: 'Payrolls' }],
    alerts: [],
  };
  expect(news(feed, 1399)).toHaveLength(0);
  expect(news(feed, 1400)[0]?.id).not.toBe(news(feed, 4100)[0]?.id);
  expect(news(feed, 5900)[0]?.group).toBe('USD blackout');
  expect(news(feed, 5901)).toHaveLength(0);
});
it('separates adherence, rule completion and net returns', () => {
  const t = {
    ticket: '1',
    netR: 1.5,
    setup: true,
    risk: true,
    news: true,
    note: '',
    strategy: 'cup',
  };
  expect(summary([])['Win rate']).toBe('—');
  expect(summary([t, { ...t, netR: -1, news: false, ticket: '2' }])).toEqual({
    'Net R': '0.50',
    'Avg R': '0.25',
    'All rules': '50%',
    'Setup followed': '100%',
    'Win rate': '50%',
  });
});
it('aligns M5 confirmations with their own candles, rejecting truncated patterns', () => {
  const rows = [9, 6, 3, 5, 9, 8, 7, 10, 9].map((low, i) => ({
    time: i * 300000,
    open: low,
    high: low + 2,
    close: low + 1,
    low,
    complete: true,
    volume: 1,
  }));
  const s = {
    id: 'a',
    kind: 'retest' as const,
    left: 0,
    right: 1200,
    origin: 2400,
    time: 2700,
    rim: 11,
    context: 'unclear',
    band: 'test',
  };
  expect(geometry(rows, s).map((p) => p.time)).toEqual([0, 600, 1200, 1800, 2100, 2400]);
  expect(geometry(rows.slice(1), s)).toEqual([]);
});
