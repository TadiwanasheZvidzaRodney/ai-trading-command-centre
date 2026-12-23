import type { CalendarFeed } from '@atc/shared';

export const version = 'ATC-001/1.0.0';
export type Bar = { time: number; open: number; high: number; low: number; close: number };
export type Kind = 'breakout' | 'retest' | 'breakout20';
type Pivot = { time: number; confirmed: number; price: number; high: boolean };
type Finding = {
  kind: Kind;
  time: number;
  rim: number;
  floor: number;
  context: string;
  left?: number;
  right?: number;
  confirmed?: number;
  pivots?: Pivot[];
  retracement?: number;
  band?: string;
  origin?: number;
};
export type Audit = Finding & { reason: string };
const step = 300;
const closeTime = (b: Bar) => b.time + step;

// Each bar is processed once in chronological order. A pivot needs two later closes.
export function scan(bars: Bar[]) {
  const events: Audit[] = [];
  let start = 0;
  const highs: Pivot[] = [],
    lows: Pivot[] = [];
  type Cup = Finding & { index: number; atr: number; bottom: number };
  let cups: Cup[] = [],
    pending: Cup[] = [];
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!,
      time = closeTime(bar);
    const record = (f: Finding, reason: string) => {
      const { index, atr, bottom, ...fields } = f as Cup;
      void index;
      void atr;
      void bottom;
      events.push({ ...fields, time, reason });
    };
    if (i && bar.time !== bars[i - 1]!.time + step) {
      for (const c of [...cups, ...pending]) record(c, 'history gap');
      start = i;
      highs.length = lows.length = 0;
      cups = [];
      pending = [];
    }
    if (i - start >= 20) {
      const prev = bars.slice(i - 20, i);
      const rim = Math.max(...prev.map((x) => x.high));
      if (bar.close > rim)
        record(
          {
            kind: 'breakout20',
            time,
            rim,
            floor: Math.min(...prev.map((x) => x.low)),
            context: 'benchmark',
          },
          'setup',
        );
    }
    pending = pending.filter((c) => {
      if (bar.low <= c.rim + c.atr * 0.1 && bar.low >= c.rim - c.atr * 0.1 && bar.close > c.rim) {
        record(c, 'setup');
        return false;
      }
      if (i - c.index === 6) {
        record(c, 'missed retest');
        return false;
      }
      return true;
    });
    if (i - start >= 4) {
      const j = i - 2,
        r = bars[j]!,
        around = bars.slice(j - 2, j + 3).filter((x) => x !== r);
      if (around.every((x) => x.low > r.low))
        lows.push({ time: r.time, confirmed: time, price: r.low, high: false });
      if (around.every((x) => x.high < r.high)) {
        highs.push({ time: r.time, confirmed: time, price: r.high, high: true });
        if (j - start >= 14) {
          const atr =
            bars.slice(j - 13, j + 1).reduce((sum, x, k) => {
              const prior = bars[j - 14 + k]!.close;
              return (
                sum + Math.max(x.high - x.low, Math.abs(x.high - prior), Math.abs(x.low - prior))
              );
            }, 0) / 14;
          // Select one left swing per right rim, breaking equal-distance ties by recency.
          const left = highs
            .filter((p) => r.time - p.time >= 12 * step && r.time - p.time <= 60 * step)
            .sort(
              (a, b) => Math.abs(a.price - r.high) - Math.abs(b.price - r.high) || b.time - a.time,
            )[0];
          if (left) {
            const n = (r.time - left.time) / step,
              body = bars.slice(j - n, j + 1);
            const rim = Math.max(left.price, r.high),
              bottom = Math.min(...body.map((x) => x.low));
            const trough = body.findIndex((x) => x.low === bottom);
            const before = (p: Pivot) =>
              p.confirmed <= left.time && p.time >= left.time - 30 * step;
            const h = highs.filter(before).slice(-2),
              l = lows.filter(before).slice(-2);
            const trend = (p: Pivot[]) =>
              p.length === 2 ? Math.sign(p[1]!.price - p[0]!.price) : 0;
            const context =
              trend(h) * trend(l) === 1 ? (trend(h) > 0 ? 'continuation' : 'reversal') : 'unclear';
            const c: Cup = {
              kind: 'breakout',
              index: j,
              atr,
              bottom,
              time,
              left: left.time,
              right: r.time,
              confirmed: time,
              pivots: [...h, ...l],
              context,
              rim,
              floor: Math.min(bars[i - 1]!.low, bar.low),
            };
            const reason =
              r.high <= bottom || !atr || Math.abs(left.price - r.high) > 0.25 * atr
                ? 'rim mismatch'
                : body.some((x) => x.high > rim)
                  ? 'higher interior high'
                  : trough < n / 4 || trough > (3 * n) / 4
                    ? 'off-centre trough'
                    : body.filter((x) => x.close <= bottom + (rim - bottom) / 4).length < 3
                      ? 'insufficient base'
                      : null;
            if (reason) record(c, reason);
            else {
              record(c, 'cup confirmed');
              cups.push(c);
            }
          }
        }
      }
    }
    cups = cups.filter((c) => {
      const length = i - c.index - 1;
      const depth = (bars[c.index]!.high - c.floor) / (bars[c.index]!.high - c.bottom);
      c.retracement = depth;
      if (depth > 0.6) {
        record(c, 'handle too deep');
        return false;
      }
      if (length >= 2 && bar.close > c.rim) {
        if (depth < 0.2) {
          record(c, 'handle too shallow');
          return false;
        }
        c.band = depth <= 0.33 ? '20–33%' : depth <= 0.5 ? '33–50%' : '50–60%';
        record(c, 'setup');
        pending.push({ ...c, kind: 'retest', index: i, origin: time });
        return false;
      }
      if (length >= 12) {
        record(c, 'handle expired');
        return false;
      }
      c.floor = Math.min(c.floor, bar.low);
      c.retracement = (bars[c.index]!.high - c.floor) / (bars[c.index]!.high - c.bottom);
      if (c.retracement > 0.6) {
        record(c, 'handle too deep');
        return false;
      }
      return true;
    });
  }
  return events;
}

export function newsGate(feed: CalendarFeed | null, now: number, minutes: number) {
  const window = minutes * 60;
  const from = Date.parse(feed?.weekStart ?? '') / 1000,
    to = Date.parse(feed?.weekEnd ?? '') / 1000;
  const age = now - Date.parse(feed?.fetchedAt ?? '') / 1000;
  const times = feed?.events.map((e) => Date.parse(e.scheduledAt) / 1000) ?? [];
  const valid =
    feed &&
    !feed.error &&
    feed.skippedCount === 0 &&
    times.length > 0 &&
    times.length < 500 &&
    age >= 0 &&
    age <= 3600 &&
    from <= now &&
    now < to &&
    to - from === 604800 &&
    times.every((t, i) => t >= from && t < to && feed.events[i]!.impact !== 'unknown');
  return (time: number) => {
    if (!valid || time - window < from || time + window >= to) return 'calendar unavailable';
    return feed.events.some(
      (e, i) => e.currency === 'USD' && e.impact === 'high' && Math.abs(times[i]! - time) <= window,
    )
      ? 'USD news blackout'
      : null;
  };
}

export function outcome(bars: Bar[], s: Audit, tick: number, cost: number) {
  const i = bars.findIndex((b) => b.time === s.time);
  if (i < 0)
    return { result: bars.at(-1)?.time === s.time - step ? 'pending' : 'entry gap', r: null };
  const entry = bars[i]!.open + cost,
    stop = s.floor - tick,
    risk = entry - stop,
    target = entry + 2 * risk;
  if (bars[i]!.open <= stop || risk <= 0) return { result: 'invalid entry', r: null };
  for (let k = 0; k < 48; k++) {
    const b = bars[i + k];
    if (!b) return { result: 'pending', r: null };
    if (b.time !== s.time + k * step) return { result: 'history gap', r: null };
    if (b.open <= stop) return { result: 'gap stop', r: (b.open - entry) / risk };
    if (b.open >= target) return { result: 'target', r: 2 };
    if (b.low <= stop && b.high >= target) return { result: 'needs ticks', r: null };
    if (b.low <= stop) return { result: 'stop', r: -1 };
    if (b.high >= target) return { result: 'target', r: 2 };
    if (k === 47) return { result: 'expiry', r: (b.close - entry) / risk };
  }
  throw new Error('Invalid exit horizon');
}

export function stats(values: (number | null)[]) {
  const sample = values.filter((v): v is number => v !== null);
  let sum = 0,
    peak = 0,
    drawdown = 0,
    streak = 0,
    longest = 0;
  for (const v of sample) {
    sum += v;
    peak = Math.max(peak, sum);
    drawdown = Math.max(drawdown, peak - sum);
    streak = v < 0 ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }
  return {
    count: sample.length,
    expectancy: sample.length ? sum / sample.length : null,
    drawdown,
    longest,
  };
}
