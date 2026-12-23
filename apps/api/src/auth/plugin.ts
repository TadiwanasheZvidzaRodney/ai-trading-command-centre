import type { Env } from '@atc/config';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import type { DatabaseLike } from '../db/mongo.js';
import { SessionService } from './session.js';
import {
  CSRF_COOKIE,
  CSRF_HEADER,
  SESSION_COOKIE,
  isMutatingMethod,
  isPublicRoute,
} from './types.js';
import type { AuthContext } from './types.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    verifyObserver?: (request: FastifyRequest) => Promise<void>;
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function registerPrivateAccess(
  app: FastifyInstance,
  options: {
    origin: string;
    port: number;
    resolveSession(token: string): Promise<AuthContext | null>;
  },
): Promise<void> {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const forwarded = Object.keys(request.headers).some((name) =>
      name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-'));
    if (
      request.raw.socket.remoteAddress !== '127.0.0.1' ||
      request.headers.host !== `localhost:${options.port}` ||
      request.headers.origin !== options.origin ||
      forwarded
    ) {
      return reply.code(403).send({ error: { code: 'PRIVATE_ACCESS_DENIED', message: 'Private access denied' } });
    }

    reply.header('access-control-allow-origin', options.origin);
    reply.header('access-control-allow-credentials', 'true');
    reply.header('vary', 'Origin');
    if (request.method === 'OPTIONS') {
      reply.header('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      reply.header(
        'access-control-allow-headers',
        'Content-Type, X-CSRF-Token, X-Knowledge-Name, X-Knowledge-Type, X-Knowledge-Consent',
      );
      return reply.code(204).send();
    }

    const token = request.cookies?.[SESSION_COOKIE];
    try {
      request.auth = token ? await options.resolveSession(token) : null;
    } catch {
      return reply.code(503).send({
        error: { code: 'SESSION_UNAVAILABLE', message: 'Session validation is unavailable' },
      });
    }
    if (!request.auth || request.auth.mode !== 'session') {
      return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
    }

    if (isMutatingMethod(request.method)) {
      const csrfCookie = request.cookies?.[CSRF_COOKIE];
      const csrfHeader = request.headers[CSRF_HEADER];
      if (typeof csrfHeader !== 'string' || !csrfCookie || !safeEqual(csrfCookie, csrfHeader)) {
        return reply.code(403).send({ error: { code: 'CSRF_INVALID', message: 'Missing or invalid CSRF token' } });
      }
    }
  });
  app.options('/*', async (_request, reply) => reply.code(204).send());
}

export async function registerAuth(
  app: FastifyInstance,
  options: { env: Env; db: DatabaseLike },
): Promise<void> {
  const { env, db } = options;
  const sessionService =
    env.AUTH_MODE === 'session' && db.db
      ? new SessionService(db.db, env.SESSION_TTL_HOURS)
      : null;

  app.decorate('authMode', env.AUTH_MODE);
  app.decorate('sessionService', sessionService);
  app.decorateRequest('auth', null);

  const verifiedObservers = new WeakSet<FastifyRequest>();
  app.addHook('onRequest', async (request, reply) => {
    const { config, url } = request.routeOptions;
    if (config.verifyObserver) {
      if (
        request.method !== 'POST' ||
        (url !== '/api/v1/mt5/streams' && url !== '/api/v1/mt5/snapshots' &&
          url !== '/api/v1/mt5/candles' && url !== '/api/v1/mt5/journal') ||
        request.headers.cookie !== undefined ||
        env.AUTH_MODE !== 'session'
      ) {
        return reply.code(401).send({ error: { code: 'DEVICE_AUTH_REQUIRED' } });
      }
      await config.verifyObserver(request);
      verifiedObservers.add(request);
      return;
    }
    if (env.AUTH_MODE === 'disabled') {
      request.auth = {
        mode: 'disabled',
        user: { id: 'dev-user', username: 'development' },
      };
      return;
    }

    const token = request.cookies?.[SESSION_COOKIE];
    if (!token || !sessionService) {
      request.auth = null;
      return;
    }
    request.auth = await sessionService.resolve(token);
  });

  app.addHook('preHandler', async (request, reply) => {
    if (request.method === 'OPTIONS') return;
    if (verifiedObservers.has(request)) return;
    if (isPublicRoute(request.url)) return;

    if (!request.auth) {
      return reply.code(401).send({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required',
          requestId: request.id,
        },
      });
    }

    if (env.AUTH_MODE === 'session' && isMutatingMethod(request.method)) {
      const cookieToken = request.cookies?.[CSRF_COOKIE];
      const headerToken = request.headers[CSRF_HEADER];
      if (
        typeof headerToken !== 'string' ||
        !cookieToken ||
        !safeEqual(cookieToken, headerToken)
      ) {
        return reply.code(403).send({
          error: {
            code: 'CSRF_INVALID',
            message: 'Missing or invalid CSRF token',
            requestId: request.id,
          },
        });
      }
    }
  });
}
