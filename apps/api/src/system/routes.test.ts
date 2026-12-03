import { createEnv } from '@atc/config';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerSystemRoutes } from './routes.js';

describe('system information', () => {
  it('exposes private listener configuration without suggesting it is running', async () => {
    const env = createEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://localhost:27017',
      SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
      AUTH_MODE: 'session',
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD_HASH: `$2b$12$${'a'.repeat(53)}`,
      API_HOST: '127.0.0.1',
      API_URL: 'http://localhost:4000',
      WEB_URL: 'http://localhost:3001',
      PRIVATE_KNOWLEDGE_ENABLED: 'true',
      PRIVATE_KNOWLEDGE_PORT: '4100',
    });
    const app = Fastify({ logger: false });
    await registerSystemRoutes(app, { env });
    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/system/info' });
      expect(response.json().privateKnowledge).toEqual({ configured: true, port: 4100 });
    } finally { await app.close(); }
  });
});
