import type { FastifyInstance, FastifyRequest } from 'fastify';
import { MongoServerError, type Db } from 'mongodb';
import { z } from 'zod';
import { AppError, UnauthorizedError } from '../errors.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const summarySchema = z
  .strictObject({
    schema: z.literal('ATC-RESEARCH-SUMMARY/1'),
    datasetId: hash,
    symbol: z.string().regex(/^[A-Za-z0-9_.-]{1,32}$/),
    ticks: z.number().int().positive().max(360_000_000),
    chunks: z.number().int().min(1).max(36),
    firstTickMs: z.number().int().positive().max(4_102_444_800_000),
    lastTickMs: z.number().int().positive().max(4_102_444_800_000),
    reportSha256: hash,
    qualification: z.literal('unverified'),
  })
  .refine(
    (x) =>
      x.lastTickMs >= x.firstTickMs &&
      x.lastTickMs - x.firstTickMs <= 180 * 86_400_000 &&
      x.ticks <= x.chunks * 10_000_000,
    'Invalid archive bounds',
  );
type Summary = z.infer<typeof summarySchema>;
interface OwnerSummaries {
  _id: string;
  summaries: Summary[];
}
const owner = (r: FastifyRequest) => {
  if (r.auth?.mode !== 'session') throw new UnauthorizedError();
  return r.auth.user.id;
};

export function registerHybridRoutes(app: FastifyInstance, db: Db) {
  const collection = db.collection<OwnerSummaries>('hybrid_research_summaries');
  const path = '/api/v1/hybrid/summaries';
  app.get(path, async (r, reply) => {
    reply.header('cache-control', 'no-store');
    const doc = await collection.findOne({ _id: owner(r) });
    return { summaries: doc?.summaries ?? [] };
  });
  app.post(
    path,
    { bodyLimit: 2048, config: { rateLimit: { max: 10, timeWindow: 60000 } } },
    async (r, reply) => {
      reply.header('cache-control', 'no-store');
      const user = owner(r);
      const summary = summarySchema.parse(r.body);
      // One bounded document per owner; Mongo's atomic update serializes concurrent retries.
      // No raw records, account identifiers, paths, order actions or governance data.
      try {
        await collection.updateOne(
          { _id: user },
          { $setOnInsert: { summaries: [] } },
          { upsert: true },
        );
      } catch (err) {
        if (!(err instanceof MongoServerError && err.code === 11000)) throw err;
      }
      await collection.updateOne(
        {
          _id: user,
          'summaries.datasetId': { $ne: summary.datasetId },
          'summaries.127': { $exists: false },
        },
        { $push: { summaries: summary } },
        { writeConcern: { w: 'majority' } },
      );
      const doc = await collection.findOne({ _id: user }, { readConcern: { level: 'majority' } });
      const stored = doc?.summaries.find((item) => item.datasetId === summary.datasetId);
      if (!stored) throw new AppError(409, 'SUMMARY_CAPACITY', 'Research summary storage is full');
      if (JSON.stringify(summarySchema.parse(stored)) !== JSON.stringify(summary))
        throw new AppError(409, 'SUMMARY_CONFLICT', 'Dataset already has a different summary');
      return { schema: 'ATC-RESEARCH-RECEIPT/1', summary: stored };
    },
  );
}
