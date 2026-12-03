import { loadEnv } from '@atc/config';
import { homedir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { seedAuthUser } from './auth/service.js';
import { ensureIndexes } from './db/indexes.js';
import { migratePaperLifecycle } from './db/paper-migrations.js';
import { MongoConnection } from './db/mongo.js';
import { createLogger } from './logger.js';
import { buildServer, startPrivateListener } from './server.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(env);
  const port = env.PORT ?? env.API_PORT;

  const mongo = new MongoConnection(env.MONGODB_URI, env.MONGODB_DB);

  try {
    await mongo.connect();
    await migratePaperLifecycle(mongo.db);
    await ensureIndexes(mongo.db);
    await seedAuthUser(env, mongo.db);
    logger.info(
      { database: env.MONGODB_DB, host: new URL(env.MONGODB_URI).host },
      'Database connected',
    );
  } catch (error) {
    logger.error(
      { err: error },
      'Database initialisation failed. Is MongoDB running? Try: npm run db:up',
    );
    process.exitCode = 1;
    return;
  }

  const app = await buildServer({ env, db: mongo });
  let privateApp: FastifyInstance | null = null;

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');
    try {
      await privateApp?.close();
      await app.close();
      await mongo.close();
    } catch (error) {
      logger.error({ err: error }, 'Error during shutdown');
    }
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    if (env.PRIVATE_KNOWLEDGE_ENABLED && !app.sessionService) {
      throw new Error('Private knowledge requires a session store');
    }
    privateApp = await startPrivateListener({
      env,
      root: path.join(homedir(), '.atc-private-knowledge'),
      resolveSession: async (token) => app.sessionService?.resolve(token) ?? null,
      scenarioExists: async (id) => {
        if (!mongo.db) throw new Error('Report store is unavailable');
        return Boolean(await mongo.db.collection('copilot_analyses').findOne(
          { id }, { projection: { _id: 1 } },
        ));
      },
    });
    await app.listen({ host: env.API_HOST, port });
    logger.info(
      {
        port,
        authMode: env.AUTH_MODE,
        tradingMode: env.TRADING_MODE,
        scheduler: env.ENABLE_SCHEDULER,
        privateKnowledgeConfigured: env.PRIVATE_KNOWLEDGE_ENABLED,
      },
      'API listening',
    );
  } catch (error) {
    logger.error({ err: error }, 'Failed to start API');
    await privateApp?.close();
    await app.close();
    await mongo.close();
    process.exit(1);
  }
}

void main();
