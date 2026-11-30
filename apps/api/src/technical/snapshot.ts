import { createClosedCandleSnapshot, type MarketDataService } from '@atc/market-data';
import type { CandleSnapshot, InstrumentSymbol, Timeframe } from '@atc/shared';
import { TechnicalAnalysisService, type TechnicalIndicators } from '@atc/technical-analysis';
import { AppError } from '../errors.js';

export interface AnalysisSnapshot {
  snapshot: CandleSnapshot;
  analysis: TechnicalIndicators;
}

export class AnalysisSnapshotService {
  constructor(
    private readonly marketData: MarketDataService,
    private readonly technical = new TechnicalAnalysisService(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async get(
    instrument: InstrumentSymbol,
    timeframe: Timeframe,
    lookback: number,
  ): Promise<AnalysisSnapshot> {
    try {
      // Fetch one extra bar because the provider may include a forming candle.
      const batch = await this.marketData.getCandles(instrument, timeframe, lookback + 1);
      if (!batch.series.candles.length)
        throw new AppError(503, 'NO_CANDLES_AVAILABLE', 'No candles available');
      const snapshot = createClosedCandleSnapshot(
        batch.series,
        instrument,
        timeframe,
        lookback,
        this.now(),
      );
      const analysis = await this.technical.analyze(
        instrument,
        timeframe,
        snapshot.series.candles.map((candle) => ({
          timestamp: candle.time,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: candle.volume ?? undefined,
        })),
      );
      return { snapshot, analysis };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        503,
        'CANDLE_SNAPSHOT_UNAVAILABLE',
        error instanceof Error ? error.message : 'Unable to create an analysis snapshot',
      );
    }
  }
}
