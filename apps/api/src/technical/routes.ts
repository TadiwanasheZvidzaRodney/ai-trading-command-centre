import type {
  TechnicalIndicators,
  Structure,
  PatternDetection,
} from '@atc/technical-analysis';
import { TechnicalAnalysisService } from '@atc/technical-analysis';
import type { MarketDataService } from '@atc/market-data';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { apiSuccess, timeframeSchema, instrumentSymbolSchema, type InstrumentSymbol, type Timeframe } from '@atc/shared';
import { AppError } from '../errors.js';
import { technicalQuerySchema } from './types.js';
import { AnalysisSnapshotService } from './snapshot.js';

interface TechnicalRouteOptions {
  marketData: MarketDataService;
  snapshots?: AnalysisSnapshotService;
}

/**
 * Parse technical route params from wildcard path
 * Instruments contain a slash (e.g., XAU/USD) so we need special parsing
 * Supports: /instrument/timeframe or /instrument/timeframe/structure or /instrument/timeframe/patterns
 */
function parseTechnicalPath(
  path: string,
): { instrument: string; timeframe: string; subpath?: string } | null {
  const segments = path.split('/').filter(Boolean);
  if (segments.length < 2) return null;

  // Check if last segment is 'structure' or 'patterns'
  let subpath: string | undefined;
  let timeframeIndex = segments.length - 1;

  if (segments[segments.length - 1] === 'structure') {
    subpath = 'structure';
    timeframeIndex = segments.length - 2;
  } else if (segments[segments.length - 1] === 'patterns') {
    subpath = 'patterns';
    timeframeIndex = segments.length - 2;
  }

  if (timeframeIndex < 1) return null;

  const instrument = segments.slice(0, timeframeIndex).join('/');
  const timeframe = segments[timeframeIndex];

  if (!instrument || !timeframe) return null;

  return {
    instrument: instrument.toUpperCase(),
    timeframe: timeframe.toLowerCase(),
    subpath,
  };
}

export async function registerTechnicalRoutes(
  app: FastifyInstance,
  options: TechnicalRouteOptions,
): Promise<void> {
  const { marketData } = options;

  // Initialize technical analysis service with app logger
  const technicalAnalysis = new TechnicalAnalysisService(app.log);
  const snapshots = options.snapshots ?? new AnalysisSnapshotService(marketData, technicalAnalysis);

  app.get('/api/v1/analysis/snapshot/*', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const parsed = parseTechnicalPath((request.params as { '*'?: string })['*'] ?? '');
    if (!parsed || parsed.subpath) throw new AppError(400, 'VALIDATION_ERROR', 'Expected instrument/timeframe');
    const instrument = instrumentSymbolSchema.parse(parsed.instrument);
    const timeframe = timeframeSchema.parse(parsed.timeframe);
    const query = technicalQuerySchema.parse(request.query);
    return apiSuccess(await snapshots.get(instrument, timeframe, query.lookback));
  });

  /**
   * GET /api/v1/technical/* - Unified technical analysis route
   * Handles:
   *   - /api/v1/technical/:instrument/:timeframe
   *   - /api/v1/technical/:instrument/:timeframe/structure
   *   - /api/v1/technical/:instrument/:timeframe/patterns
   */
  app.get('/api/v1/technical/*', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');

    try {
      const rawPath = (request.params as { '*'?: string })['*'] ?? '';
      const parsed = parseTechnicalPath(rawPath);

      if (!parsed) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Invalid technical analysis endpoint format. Expected: /api/v1/technical/:instrument/:timeframe[/structure|/patterns]',
        );
      }

      // Validate instrument and timeframe
      const instrument = instrumentSymbolSchema.parse(parsed.instrument);
      const timeframe = timeframeSchema.parse(parsed.timeframe);
      const query = technicalQuerySchema.parse(request.query);

      const { analysis } = await snapshots.get(instrument, timeframe, query.lookback);

      // Return based on subpath
      if (parsed.subpath === 'structure') {
        const structure: Structure = analysis.structure;
        return apiSuccess({
          trend: structure.trend,
          resistance_levels: structure.resistance_levels,
          support_levels: structure.support_levels,
          swing_high: structure.swing_high,
          swing_low: structure.swing_low,
        });
      }

      if (parsed.subpath === 'patterns') {
        const patterns: PatternDetection[] = analysis.patterns;
        return apiSuccess({ patterns });
      }

      // Default: return complete analysis
      return apiSuccess(analysis);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw error;
    }
  });
}
