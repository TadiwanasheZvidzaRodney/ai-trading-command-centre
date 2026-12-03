import { TIMEFRAME_MS, type CandleSnapshot } from '@atc/shared';
import type { CopilotAnalysisResponse } from './hooks';

type ReportIdentity = Pick<CopilotAnalysisResponse['evidence'],
  'instrument' | 'timeframe' | 'lookback' | 'candle_count' | 'latest_candle_time' | 'snapshot'>;

export async function loadReportSnapshot(
  evidence: ReportIdentity,
  snapshot: CandleSnapshot | null | undefined,
): Promise<{ snapshot: CandleSnapshot | null; error: string | null }> {
  if (!evidence.snapshot) {
    return { snapshot: null, error: 'This report has no snapshot identity. The chart and capture are unavailable.' };
  }
  if (!snapshot) {
    return { snapshot: null, error: 'The candle snapshot was not included in this report. The chart and capture are unavailable.' };
  }
  try {
    return await verifyReportSnapshot(evidence, snapshot)
      ? { snapshot, error: null }
      : { snapshot: null, error: 'Snapshot mismatch or unsafe data. No chart or capture is shown.' };
  } catch {
    return { snapshot: null, error: 'The report snapshot could not be verified or is unavailable. No chart or capture is shown.' };
  }
}

/** Recompute the v1 server content hash before using the report's snapshot. */
export async function verifyReportSnapshot(evidence: ReportIdentity, snapshot: CandleSnapshot): Promise<boolean> {
  const identity = evidence.snapshot;
  const series = snapshot?.series;
  if (!identity || !series || !globalThis.crypto?.subtle || snapshot.policyVersion !== 1 ||
      !snapshot.decisionReady || snapshot.stale || series.proxy || identity.proxy ||
      series.quality === 'proxy' || series.quality === 'delayed' ||
      series.provider.quality === 'proxy' || series.provider.quality === 'delayed' ||
      snapshot.id !== identity.id || snapshot.inputHash !== identity.input_hash ||
      snapshot.id !== `snapshot_${snapshot.inputHash}` ||
      snapshot.asOf !== identity.as_of || series.provider.id !== identity.provider ||
      series.quality !== identity.quality || identity.closed_only !== true ||
      series.instrument !== evidence.instrument || series.timeframe !== evidence.timeframe ||
      snapshot.requestedLookback !== evidence.lookback ||
      series.candles.length !== evidence.candle_count || !series.candles.length ||
      series.gaps.some((gap) => !gap.expected)) return false;
  const period = TIMEFRAME_MS[series.timeframe];
  const last = series.candles[series.candles.length - 1];
  if (!period || !last || new Date(last.time).toISOString() !== evidence.latest_candle_time ||
      new Date(last.time + period).toISOString() !== snapshot.asOf ||
      series.candles.some((candle, index) => candle.complete === false || candle.time % 1000 !== 0 ||
        candle.time + period > Date.parse(snapshot.capturedAt) ||
        (index > 0 && candle.time <= series.candles[index - 1]!.time))) return false;
  const content = JSON.stringify({
    policyVersion: snapshot.policyVersion,
    instrument: series.instrument,
    timeframe: series.timeframe,
    lookback: snapshot.requestedLookback,
    provider: series.provider,
    quality: series.quality,
    proxy: series.proxy,
    proxyFor: series.proxyFor,
    candles: series.candles,
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hash === identity.input_hash;
}
