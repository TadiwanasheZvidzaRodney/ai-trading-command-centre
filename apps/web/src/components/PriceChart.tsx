'use client';

import { annotate, type Pattern } from './mt5/annotations';
import type { CandleSeries } from '@atc/shared';
import type { IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { captureChartLocally } from './chartCapture';

function isIntraday(timeframe: CandleSeries['timeframe']): boolean {
  return ['1m', '5m', '15m', '30m', '1h', '4h'].includes(timeframe);
}

export function PriceChart({
  setup,
  series,
  pricePrecision,
  tickSize,
  captureIdentity,
}: {
  setup?: Pattern;
  series: CandleSeries;
  pricePrecision: number;
  tickSize: number;
  /** Only supplied after the report's content hash has been verified. */
  captureIdentity?: { id: string; provider: string; asOf: string };
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [chartReady, setChartReady] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);
  const [capture, setCapture] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || series.candles.length === 0) return;

    let cancelled = false;
    let chart: IChartApi | null = null;
    let candleSeries: ISeriesApi<'Candlestick'> | null = null;
    let volumeSeries: ISeriesApi<'Histogram'> | null = null;
    let resizeObserver: ResizeObserver | null = null;

    async function mount() {
      const lib = await import('lightweight-charts');
      const { CandlestickSeries, HistogramSeries, createChart } = lib;
      if (cancelled || !container) return;

      chart = createChart(container, {
        width: container.clientWidth,
        height: container.clientHeight || 420,
        layout: {
          background: { color: 'transparent' },
          textColor: '#94a3b8',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          fontSize: 11,
        },
        grid: {
          vertLines: { color: 'rgba(148, 163, 184, 0.08)' },
          horzLines: { color: 'rgba(148, 163, 184, 0.08)' },
        },
        rightPriceScale: {
          borderColor: 'rgba(148, 163, 184, 0.18)',
        },
        timeScale: {
          borderColor: 'rgba(148, 163, 184, 0.18)',
          timeVisible: isIntraday(series.timeframe),
          secondsVisible: false,
          rightOffset: 4,
        },
        crosshair: {
          vertLine: { color: 'rgba(45, 212, 191, 0.5)', labelBackgroundColor: '#0f766e' },
          horzLine: { color: 'rgba(45, 212, 191, 0.5)', labelBackgroundColor: '#0f766e' },
        },
        localization: {
          priceFormatter: (price: number) => price.toFixed(pricePrecision),
        },
      });

      candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: '#22c55e',
        downColor: '#ef4444',
        borderVisible: false,
        wickUpColor: '#22c55e',
        wickDownColor: '#ef4444',
        priceFormat: {
          type: 'price',
          precision: pricePrecision,
          minMove: tickSize,
        },
      });

      candleSeries.setData(
        series.candles.map((candle) => ({
          time: Math.floor(candle.time / 1000) as UTCTimestamp,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
        })),
      );

      const volumeCandles = series.candles.filter((candle) => candle.volume !== null);
      if (volumeCandles.length > 0) {
        volumeSeries = chart.addSeries(HistogramSeries, {
          priceFormat: { type: 'volume' },
          priceScaleId: '',
          lastValueVisible: false,
          priceLineVisible: false,
        });
        volumeSeries.priceScale().applyOptions({
          scaleMargins: { top: 0.82, bottom: 0 },
        });
        volumeSeries.setData(
          volumeCandles.map((candle) => ({
            time: Math.floor(candle.time / 1000) as UTCTimestamp,
            value: candle.volume ?? 0,
            color:
              candle.close >= candle.open ? 'rgba(34, 197, 94, 0.32)' : 'rgba(239, 68, 68, 0.32)',
          })),
        );
      }

      chart.timeScale().fitContent();
      annotate(chart, candleSeries, lib, series.candles, setup);
      chartRef.current = chart;
      setChartReady(true);

      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry || !chart) return;
        const width = Math.floor(entry.contentRect.width);
        if (width > 0) {
          chart.applyOptions({ width, height: container.clientHeight || 420 });
        }
      });
      resizeObserver.observe(container);
    }

    void mount().catch(() => {
      if (!cancelled) setChartError('The chart could not be rendered. Capture is unavailable.');
    });

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      volumeSeries = null;
      candleSeries = null;
      chartRef.current = null;
      chart?.remove();
      chart = null;
    };
  }, [setup, series, pricePrecision, tickSize]);

  if (series.candles.length === 0) {
    return (
      <div className="empty-state">
        <h3>No candles available</h3>
        <p>The provider returned an empty series. No synthetic candles were generated.</p>
      </div>
    );
  }

  return (
    <div>
      {chartError && (
        <p className="banner error" role="alert">
          {chartError}
        </p>
      )}
      <div
        ref={containerRef}
        className="price-chart"
        role="img"
        aria-label={`${series.instrument} ${series.timeframe} candlestick chart from ${series.from} to ${series.to}`}
      />
      {captureIdentity && (
        <div className="snapshot-capture">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!chartReady || !!chartError}
            onClick={() => {
              try {
                if (!chartRef.current) throw new Error('Chart not ready');
                setCapture(captureChartLocally(chartRef.current));
              } catch {
                setChartError(
                  'Local chart capture failed. Please try again after reloading the report.',
                );
              }
            }}
          >
            Capture chart locally
          </button>
          <p>Capture stays in this browser; it is not uploaded.</p>
          {capture && (
            <figure>
              {/* This image is generated locally by lightweight-charts, not fetched remotely. */}
              <img src={capture} alt={`${series.instrument} ${series.timeframe} captured chart`} />
              <figcaption>
                Snapshot {captureIdentity.id} · {captureIdentity.provider} · Closed through{' '}
                {captureIdentity.asOf}
              </figcaption>
            </figure>
          )}
        </div>
      )}
    </div>
  );
}
