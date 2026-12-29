import { readGovernanceDiagnostics } from './governance-diagnostics.js';
import { evaluateGovernance } from './governance.js';
import { readProtectionEvidence } from './protection.js';
import { previewShadowRisk } from './shadow-risk.js';
import { readExecutionControl, changeExecutionControl } from './execution-control.js';
import { report, saveReview } from './reviews.js';
import { ledger } from './reconcile.js';
import { readChallenge, saveChallenge } from './challenge.js';
import type { CalendarService } from '@atc/economic-calendar';
import { Scanner } from './scanner.js';
import { journalBatch, readJournal, saveJournal } from './journal.js';
import { research } from './research.js';
import { readHistory, saveHistory } from './history.js';
import { mt5SnapshotSchema, mt5Frame, mt5HistoryBatch } from '@atc/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from 'mongodb';
import { z } from 'zod';
import { AppError, UnauthorizedError } from '../errors.js';
import { ObserverService } from './service.js';

const base = '/api/v1/mt5';
const pair = z.strictObject({
  name: z.string().trim().min(1).max(64),
  symbol: mt5SnapshotSchema.shape.symbol,
});
const open = z.strictObject({ nonce: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/) });
const owner = (r: FastifyRequest) => {
  if (r.auth?.mode !== 'session') throw new UnauthorizedError();
  return r.auth.user.id;
};
const id = (r: FastifyRequest) => z.object({ id: z.uuid() }).parse(r.params).id;

export function registerMt5Routes(
  app: FastifyInstance,
  db: Db,
  calendar: CalendarService,
  minutes: number,
) {
  const service = new ObserverService(db);
  const scanner = new Scanner(db, service, calendar, minutes);
  const identities = new WeakMap<
    FastifyRequest,
    Awaited<ReturnType<ObserverService['authenticate']>>
  >();
  function device(r: FastifyRequest) {
    const d = identities.get(r);
    if (!d) throw new UnauthorizedError();
    return d;
  }
  const limit = app.createRateLimit({
    max: 60,
    timeWindow: 60000,
    keyGenerator: (r) => 'mt5:' + device(r)._id,
  });
  const config = {
    verifyObserver: async (r: FastifyRequest) => {
      identities.set(r, await service.authenticate(r.headers.authorization));
      const result = await limit(r);
      if (!result.isAllowed && result.isExceeded)
        throw new AppError(429, 'MT5_RATE_LIMIT', 'Device rate limit exceeded');
    },
  };
  app.register(
    async (scope) => {
      scope.addHook('onRequest', async (_r, reply) => {
        reply.header('cache-control', 'no-store');
      });
      scope.post('/devices', async (r, reply) => {
        const created = await service.pair(owner(r), pair.parse(r.body));
        r.log.info({ deviceId: created.id }, 'MT5 device paired');
        return reply.code(201).send(created);
      });
      scope.get('/devices', async (r) => service.list(owner(r)));
      scope.get('/devices/:id/trades', async (r) => ledger(db, owner(r), id(r)));
      scope.get('/devices/:id/reviews', async (r) =>
        report(db, owner(r), id(r), calendar, minutes),
      );
      scope.post('/devices/:id/reviews', async (r) => saveReview(db, owner(r), id(r), r.body));
      scope.get('/challenge', async (r) => readChallenge(db, owner(r)));
      scope.post('/challenge', async (r) => saveChallenge(db, owner(r), r.body));
      scope.get('/notifications', async (r) => {
        const user = owner(r);
        return scanner.inbox(user, await service.list(user));
      });
      scope.get('/devices/:id/status', async (r) => service.read(owner(r), id(r)));
      scope.post('/devices/:id/shadow-risk', { bodyLimit: 1024 }, async (r) =>
        previewShadowRisk(db, owner(r), id(r), r.body),
      );
      scope.post('/devices/:id/governance', { bodyLimit: 1024 }, async (r) => {
        z.strictObject({}).parse(r.body);
        return evaluateGovernance(db, owner(r), id(r), calendar, minutes);
      });
      scope.get(
        '/devices/:id/governance-diagnostics',
        { config: { rateLimit: { max: 6, timeWindow: 60000 } } },
        async (r) => readGovernanceDiagnostics(db, owner(r), id(r)),
      );
      scope.get('/devices/:id/protection', async (r) =>
        readProtectionEvidence(db, owner(r), id(r)),
      );
      scope.get('/devices/:id/execution-control', async (r) =>
        readExecutionControl(db, owner(r), id(r)),
      );
      scope.post('/devices/:id/execution-control', { bodyLimit: 1024 }, async (r) =>
        changeExecutionControl(db, owner(r), id(r), r.body),
      );
      for (const action of ['rotate', 'revoke']) {
        scope.post('/devices/:id/' + action, async (r) => {
          const result = await service.change(owner(r), id(r), action === 'rotate');
          r.log.info({ deviceId: result.id, action }, 'MT5 credential changed');
          return result;
        });
      }
      scope.get('/devices/:id/atc-001/alerts', async (r) => scanner.recent(owner(r), id(r)));
      scope.post('/devices/:id/atc-001', async (r) => {
        const user = owner(r);
        const { extraCost } = z
          .strictObject({ extraCost: z.number().min(0).max(100) })
          .parse(r.body);
        return scanner.run(user, id(r), false, extraCost);
      });
      scope.get('/devices/:id/research', async (r) => {
        const user = owner(r);
        const query = z
          .strictObject({
            timeframe: mt5Frame,
            limit: z.coerce.number().int().min(1).max(500).default(200),
          })
          .parse(r.query);
        return research(db, service, user, id(r), query.timeframe, query.limit);
      });
      scope.get('/devices/:id/candles', async (r) => {
        const user = owner(r),
          deviceId = id(r);
        const query = z
          .strictObject({
            timeframe: mt5Frame,
            after: z.coerce.number().int().nonnegative().default(0),
            limit: z.coerce.number().int().min(1).max(500).default(100),
          })
          .parse(r.query);
        await service.read(user, deviceId);
        return readHistory(db, user, deviceId, query.timeframe, query.after, query.limit);
      });
      scope.get('/devices/:id/journal', async (r) => {
        const user = owner(r);
        const deviceId = id(r);
        const { page } = z
          .strictObject({ page: z.coerce.number().int().min(0).max(1000000).default(0) })
          .parse(r.query);
        await service.read(user, deviceId);
        return readJournal(db, user, deviceId, page);
      });
      scope.post('/journal', { config, bodyLimit: 65536 }, async (r, reply) => {
        const batch = journalBatch.parse(r.body);
        await saveJournal(db, device(r), batch);
        if (r.headers['x-atc-receipt'] === 'v1') {
          return reply
            .type('text/plain')
            .send(`ATC1 JOURNAL ${batch.streamId} ${batch.generation} ${batch.sequence}`);
        }
        return { sequence: batch.sequence };
      });
      const ingest = { config, bodyLimit: 16384 };
      scope.post('/candles', ingest, async (r, reply) => {
        const batch = mt5HistoryBatch.parse(r.body);
        const source = device(r);
        const ack = await saveHistory(db, source, batch);
        // Calendar I/O must never delay the terminal's history receipt.
        if (
          batch.timeframe === 'M5' &&
          batch.bars.length &&
          ack.through > (source.history?.M5?.through ?? 0) &&
          Date.now() / 1000 - ack.through < 600
        ) {
          void scanner.run(source.ownerId, source._id, true).catch(() => {
            app.log.warn({ deviceId: source._id }, 'MT5 setup scan unavailable');
          });
        }
        if (r.headers['x-atc-receipt'] === 'v1') {
          return reply
            .type('text/plain')
            .send(
              `ATC1 BARS ${batch.streamId} ${batch.generation} ${batch.timeframe} ${ack.revision} ${ack.through}`,
            );
        }
        return ack;
      });
      // A bounded ASCII receipt avoids a general JSON parser in the terminal.
      // Generate it only after the same durable write used by the JSON client.
      scope.post('/streams', ingest, async (r, reply) => {
        const stream = await service.open(device(r), open.parse(r.body).nonce);
        if (r.headers['x-atc-receipt'] === 'v1') {
          return reply
            .type('text/plain')
            .send(`ATC1 STREAM ${stream.streamId} ${stream.generation}`);
        }
        return stream;
      });
      scope.post('/snapshots', ingest, async (r, reply) => {
        const observation = mt5SnapshotSchema.parse(r.body);
        const ack = await service.accept(device(r), observation);
        if (r.headers['x-atc-receipt'] === 'v1') {
          return reply
            .type('text/plain')
            .send(`ATC1 ACK ${observation.streamId} ${observation.generation} ${ack.sequence}`);
        }
        return ack;
      });
    },
    { prefix: base },
  );
}
