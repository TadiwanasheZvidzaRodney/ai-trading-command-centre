import cookie from '@fastify/cookie';
import type { Env } from '@atc/config';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerPrivateAccess } from './auth/plugin.js';
import type { AuthContext } from './auth/types.js';
import { KnowledgeCore } from './knowledge/core.js';
import { registerKnowledgeRoutes } from './knowledge/routes.js';

export async function buildPrivateServer(options: {
  env: Env;
  resolveSession(token: string): Promise<AuthContext | null>;
  registerRoutes(app: FastifyInstance): Promise<void>;
}): Promise<FastifyInstance> {
  if (!options.env.PRIVATE_KNOWLEDGE_ENABLED) {
    throw new Error('Private knowledge is disabled');
  }

  const app = Fastify({ logger: false, trustProxy: false, bodyLimit: 10 * 1024 * 1024 });
  app.setErrorHandler((error, _request, reply) => {
    const statusCode = error && typeof error === 'object' && 'statusCode' in error
      ? error.statusCode : undefined;
    const status = typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500
      ? statusCode : 500;
    reply.code(status).send({
      error: {
        code: status === 413 ? 'BODY_TOO_LARGE' : status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
        message: status === 413 ? 'Request is too large' : status === 500
          ? 'Private request failed' : 'Invalid private request',
      },
    });
  });
  await app.register(cookie, { secret: options.env.SESSION_SECRET });
  await registerPrivateAccess(app, {
    origin: new URL(options.env.WEB_URL).origin,
    port: options.env.PRIVATE_KNOWLEDGE_PORT,
    resolveSession: options.resolveSession,
  });
  await options.registerRoutes(app);
  return app;
}

export async function startPrivateListener(options: {
  env: Env;
  root: string;
  resolveSession(token: string): Promise<AuthContext | null>;
  scenarioExists(id: string): Promise<boolean>;
}): Promise<FastifyInstance | null> {
  if (!options.env.PRIVATE_KNOWLEDGE_ENABLED) return null;
  const store = await KnowledgeCore.open(options.root);
  const app = await buildPrivateServer({
    env: options.env,
    resolveSession: options.resolveSession,
    registerRoutes: (server) => registerKnowledgeRoutes(server, {
      store, scenarioExists: options.scenarioExists,
    }),
  });
  try {
    await app.listen({ host: '127.0.0.1', port: options.env.PRIVATE_KNOWLEDGE_PORT });
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
