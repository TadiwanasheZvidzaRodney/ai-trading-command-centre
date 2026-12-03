import { apiSuccess, type InstrumentSymbol, type Timeframe } from '@atc/shared';
import type { MarketDataService } from '@atc/market-data';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, z } from 'zod';
import { AppError, zodDetails } from '../errors.js';
import { evaluateHistoricalScenarios } from './evaluation.js';
import type { CopilotScenarioStore } from './store.js';

const requestSchema = z.strictObject({
  instrument: z.enum(['XAU/USD', 'EUR/USD', 'GBP/USD']),
  timeframe: z.enum(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1wk']),
  spreadPips: z.number().finite().min(0).max(1_000),
  slippagePips: z.number().finite().min(0).max(1_000),
  commissionPerLot: z.number().finite().min(0).max(100_000),
  limit: z.number().int().min(1).max(500).optional().default(500),
});

export interface CopilotEvaluationRouteOptions {
  store: CopilotScenarioStore;
  marketData: MarketDataService;
  now?: () => Date;
}

export async function registerCopilotEvaluationRoutes(
  app: FastifyInstance,
  options: CopilotEvaluationRouteOptions,
): Promise<void> {
  app.post<{ Body: unknown }>(
    '/api/v1/copilot/evaluation',
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', 'no-store');
      let input: z.infer<typeof requestSchema>;
      try {
        input = requestSchema.parse(request.body);
      } catch (error) {
        if (error instanceof ZodError) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', zodDetails(error));
        }
        throw error;
      }

      const instrument: InstrumentSymbol = input.instrument;
      const timeframe: Timeframe = input.timeframe;
      const records = await options.store.listForEvaluation({
        instrument,
        timeframe,
        limit: input.limit,
      });
      const now = options.now ?? (() => new Date());
      const series =
        records.length === 0
          ? null
          : (await options.marketData.getCandles(instrument, timeframe, 5_000)).series;
      const assessedAt = now();

      const result = evaluateHistoricalScenarios({
        records,
        series,
        instrument,
        timeframe,
        costs: {
          spreadPips: input.spreadPips,
          slippagePips: input.slippagePips,
          commissionPerLot: input.commissionPerLot,
        },
        assessedAt,
      });
      app.log.info(
        {
          instrument,
          timeframe,
          provider: result.source.provider,
          storedRecords: result.summary.storedRecords,
          directionalSignals: result.summary.directionalSignals,
          evaluated: result.summary.evaluated,
          failures: result.summary.failures,
          status: result.summary.status,
        },
        'Copilot historical evaluation completed',
      );
      return apiSuccess(result, assessedAt.toISOString());
    },
  );
}
