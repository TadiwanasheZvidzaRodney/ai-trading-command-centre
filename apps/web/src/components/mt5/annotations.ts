import type * as Charts from 'lightweight-charts';
import type { CandleSeries } from '@atc/shared';
import type { ISeriesApi, UTCTimestamp } from 'lightweight-charts';
export type Pattern = {
  id: string;
  kind: 'breakout' | 'retest';
  left: number;
  right: number;
  origin?: number;
  time: number;
  rim: number;
  context: string;
  band: string;
};
export function geometry(candles: CandleSeries['candles'], s: Pattern) {
  const index = (t: number) => candles.findIndex((c) => c.time === t * 1000);
  // Swing timestamps are opens. Confirmations are M5 closes.
  const l = index(s.left),
    r = index(s.right),
    b = index((s.origin ?? s.time) - 300),
    end = index(s.time - 300);
  if (l < 0 || r <= l + 1 || b <= r + 1 || (s.kind === 'retest' ? end <= b : end !== b)) return [];
  const low = (from: number, to: number) =>
    candles.slice(from + 1, to).reduce((a, c) => (a.low <= c.low ? a : c));
  const point = (c: (typeof candles)[number], value: number, text: string) => ({
    time: (c.time / 1000) as UTCTimestamp,
    value,
    text,
  });
  const cup = low(l, r),
    handle = low(r, b);
  return [
    point(candles[l]!, candles[l]!.high, ''),
    point(cup, cup.low, 'Cup'),
    point(candles[r]!, candles[r]!.high, ''),
    point(handle, handle.low, 'Handle'),
    point(candles[b]!, candles[b]!.close, 'Break'),
    ...(end > b ? [point(candles[end]!, candles[end]!.low, 'Retest')] : []),
  ];
}
export function annotate(
  chart: Charts.IChartApi,
  series: ISeriesApi<'Candlestick'>,
  lib: typeof Charts,
  candles: CandleSeries['candles'],
  setup?: Pattern,
) {
  if (!setup) return;
  const points = geometry(candles, setup);
  if (!points.length) return;
  const color = '#68e6c2';
  chart
    .addSeries(lib.LineSeries, {
      color,
      lineWidth: 2,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    })
    .setData(points);
  series.createPriceLine({
    price: setup.rim,
    color: '#ffcb75',
    lineWidth: 1,
    lineStyle: lib.LineStyle.Dashed,
    title: 'Rim',
  });
  lib.createSeriesMarkers(
    series,
    points
      .filter((p) => p.text)
      .map(({ time, text }) => ({
        time,
        text,
        color: text === 'Break' ? '#ffcb75' : color,
        position: text === 'Break' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        size: 0.7,
      })),
  );
  chart.timeScale().setVisibleRange({ from: points[0]!.time, to: points.at(-1)!.time });
}
