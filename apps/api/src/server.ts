import { registerHybridRoutes } from './hybrid/routes.js';
import { registerInbox } from './mt5/inbox.js';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { riskConfigFromEnv, type Env } from '@atc/config';
import { CalendarService } from '@atc/economic-calendar';
import { MarketDataError, MarketDataService } from '@atc/market-data';
import { NewsService } from '@atc/news';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { registerAuth } from './auth/plugin.js';
import { registerBacktestRoutes } from './backtesting/routes.js';
import { registerAuthRoutes } from './auth/routes.js';
import type { DatabaseLike } from './db/mongo.js';
import { AppError, zodDetails } from './errors.js';
import { registerHealthRoutes } from './health/routes.js';
import { MongoCalendarStore, MongoNewsStore } from './intelligence/repository.js';
import { registerIntelligenceRoutes } from './intelligence/routes.js';
import { loggerOptions } from './logger.js';
import { MongoMarketDataStore } from './market/repository.js';
import { registerMt5Routes } from './mt5/routes.js';
import { registerMarketRoutes } from './market/routes.js';
import { registerSystemRoutes } from './system/routes.js';
import { registerTechnicalRoutes } from './technical/routes.js';
import { MongoTaskStore, type TaskStore } from './tasks/repository.js';
import { registerTaskRoutes } from './tasks/routes.js';
import { registerCopilotRoutes, type AIAnalysisService } from './copilot/routes.js';
import { CopilotAnalysisService } from './copilot/service.js';
import { MongoCopilotAnalysisStore } from './copilot/store.js';
import { registerCopilotEvaluationRoutes } from './copilot/evaluation-routes.js';
import { AnalysisSnapshotService } from './technical/snapshot.js';
import { registerPaperTradingRoutes } from './paper-trading/routes.js';
import { PaperTradingService } from './paper-trading/service.js';
import { startPaperTradingScheduler } from './paper-trading/scheduler.js';

export { buildPrivateServer, startPrivateListener } from './private-server.js';
export { registerKnowledgeRoutes } from './knowledge/routes.js';

const VERSION = '0.1.0';

function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
          requestId: request.id,
        },
      });
      return;
    }

    if (error instanceof MarketDataError) {
      const statusCode = error.code === 'PROVIDER_INVALID_RESPONSE' ? 502 : 503;
      reply.code(statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
          requestId: request.id,
        },
      });
      return;
    }

    if (error instanceof ZodError) {
      reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request',
          details: zodDetails(error),
          requestId: request.id,
        },
      });
      return;
    }

    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode === 429) {
      reply.code(429).send({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please slow down.',
          requestId: request.id,
        },
      });
      return;
    }

    if (statusCode && statusCode >= 400 && statusCode < 500) {
      reply.code(statusCode).send({
        error: {
          code: 'BAD_REQUEST',
          message: error instanceof Error ? error.message : 'Bad request',
          requestId: request.id,
        },
      });
      return;
    }

    request.log.error({ err: error }, 'Unhandled request error');
    reply.code(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
        requestId: request.id,
      },
    });
  });
}

export interface BuildServerOptions {
  env: Env;
  db: DatabaseLike;
  logger?: FastifyServerOptions['logger'];
  marketData?: MarketDataService;
  taskStore?: TaskStore;
  news?: NewsService;
  calendar?: CalendarService;
  aiAnalysis?: AIAnalysisService;
}

export async function buildServer(options: BuildServerOptions): Promise<FastifyInstance> {
  const { env, db } = options;

  const app = Fastify({
    logger: options.logger !== undefined ? options.logger : loggerOptions(env),
    genReqId: (request) =>
      typeof request.headers['x-request-id'] === 'string'
        ? request.headers['x-request-id']
        : randomUUID(),
    requestIdHeader: 'x-request-id',
    trustProxy: env.NODE_ENV === 'production',
    bodyLimit: 1_048_576,
  });

  registerErrorHandler(app);

  const marketData =
    options.marketData ??
    new MarketDataService({
      env,
      store: new MongoMarketDataStore(db.db),
      logger: {
        warn: (context, message) => app.log.warn(context, message),
        error: (context, message) => app.log.error(context, message),
      },
    });
  const taskStore = options.taskStore ?? new MongoTaskStore(db.db);
  const news =
    options.news ??
    new NewsService({
      env: {
        NEWS_RSS_FEEDS: env.NEWS_RSS_FEEDS,
        NEWS_POLL_MINUTES: env.NEWS_POLL_MINUTES,
      },
      store: new MongoNewsStore(db.db),
      logger: {
        warn: (context, message) => app.log.warn(context, message),
        error: (context, message) => app.log.error(context, message),
      },
    });
  const calendar =
    options.calendar ??
    new CalendarService({
      env: { CALENDAR_POLL_MINUTES: env.CALENDAR_POLL_MINUTES },
      store: new MongoCalendarStore(db.db),
      logger: {
        warn: (context, message) => app.log.warn(context, message),
        error: (context, message) => app.log.error(context, message),
      },
    });

  const analysisSnapshots = new AnalysisSnapshotService(marketData);
  const copilotStore = db.db ? new MongoCopilotAnalysisStore(db.db) : undefined;
  const aiAnalysis =
    options.aiAnalysis ??
    new CopilotAnalysisService({
      env,
      marketData,
      calendar,
      news,
      snapshots: analysisSnapshots,
      store: copilotStore,
      logger: {
        info: (context, message) => app.log.info(context, message),
        warn: (context, message) => app.log.warn(context, message),
        error: (context, message) => app.log.error(context, message),
      },
    });

  await app.register(cookie, { secret: env.SESSION_SECRET });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
  });

  await app.register(cors, {
    origin: new URL(env.WEB_URL).origin,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW,
    allowList: (request) => request.url.startsWith('/health') || request.url.startsWith('/docs'),
  });

  if (env.NODE_ENV !== 'production') {
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'AI Trading Command Centre API',
          version: VERSION,
          description:
            'Personal trading research API. Research and paper trading only; live execution is not implemented.',
        },
        servers: [{ url: env.API_URL }],
        components: {
          securitySchemes: {
            cookieAuth: { type: 'apiKey', in: 'cookie', name: 'atc_session' },
          },
        },
      },
    });
  }

  await registerAuth(app, { env, db });
  await registerHealthRoutes(app, { env, db, marketData, news, calendar, aiAnalysis });
  await registerAuthRoutes(app, { env, db });
  if (env.MT5_OBSERVER_ENABLED) {
    if (!db.db || env.AUTH_MODE !== 'session') {
      throw new Error('MT5 Observer requires MongoDB and session authentication');
    }
    registerMt5Routes(app, db.db, calendar, riskConfigFromEnv(env).eventBlackoutMinutes);
  }
  if (db.db && env.AUTH_MODE === 'session') registerHybridRoutes(app, db.db);
  await registerMarketRoutes(app, { marketData });
  await registerTechnicalRoutes(app, { marketData, snapshots: analysisSnapshots });
  await registerTaskRoutes(app, { store: taskStore });
  await registerIntelligenceRoutes(app, { news, calendar });
  await registerCopilotRoutes(app, { aiAnalysis });
  if (copilotStore) {
    await registerCopilotEvaluationRoutes(app, { store: copilotStore, marketData });
  }
  if (db.db) {
    await registerBacktestRoutes(app, { db: db.db, marketData });
    const paperTrading = new PaperTradingService({
      db: db.db,
      env,
      marketData,
      calendar,
      logger: {
        info: (context, message) => app.log.info(context, message),
        warn: (context, message) => app.log.warn(context, message),
        error: (context, message) => app.log.error(context, message),
      },
    });
    if (env.MT5_OBSERVER_ENABLED)
      registerInbox(app, db.db, calendar, paperTrading, env.ENABLE_SCHEDULER);
    await registerPaperTradingRoutes(app, {
      db: db.db,
      env,
      marketData,
      calendar,
      service: paperTrading,
      logger: {
        warn: (context, message) => app.log.warn(context, message),
        error: (context, message) => app.log.error(context, message),
      },
    });
    if (env.ENABLE_SCHEDULER) {
      const stopScheduler = startPaperTradingScheduler({
        service: paperTrading,
        intervalSeconds: env.PAPER_EVAL_INTERVAL_SECONDS,
        logger: {
          info: (context, message) => app.log.info(context, message),
          warn: (context, message) => app.log.warn(context, message),
          error: (context, message) => app.log.error(context, message),
        },
      });
      app.addHook('onClose', async () => {
        stopScheduler();
      });
    }
  }
  await registerSystemRoutes(app, { env });

  app.get('/', async () => ({
    name: 'AI Trading Command Centre API',
    version: VERSION,
    status: 'ok',
    health: '/health',
    docs: env.NODE_ENV !== 'production' ? '/docs' : null,
    marketData: '/api/v1/market/quotes',
    technical: '/api/v1/technical/:instrument/:timeframe',
    news: '/api/v1/news',
    calendar: '/api/v1/calendar',
    liveTradingEnabled: false,
  }));

  if (env.NODE_ENV !== 'production') {
    await app.register(swaggerUi, {
      routePrefix: '/docs',
      uiConfig: { docExpansion: 'list', deepLinking: true },
    });
  }

  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
        requestId: request.id,
      },
    });
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });

  return app;
}

