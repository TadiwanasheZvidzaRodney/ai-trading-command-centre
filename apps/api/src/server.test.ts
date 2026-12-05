import { createEnv } from '@atc/config';
import type { Db } from 'mongodb';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseLike } from './db/mongo.js';
import { buildPrivateServer, buildServer, startPrivateListener } from './server.js';

const baseEnv = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://localhost:27017',
  SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
  AUTH_MODE: 'disabled',
  LIVE_TRADING_ENABLED: 'false',
  ENABLE_SCHEDULER: 'false',
};

const bcryptLikeHash = `$2b$12$${'a'.repeat(53)}`;

function stubDb(healthy = true): DatabaseLike {
  return {
    db: null as Db | null,
    ping: async () => healthy,
  };
}

const servers: Array<{ close: () => Promise<void> }> = [];

async function makeServer(overrides: Record<string, string> = {}, healthy = true) {
  const app = await buildServer({
    env: createEnv({ ...baseEnv, ...overrides }),
    db: stubDb(healthy),
    logger: false,
  });
  servers.push(app);
  return app;
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
});

describe('API foundation', () => {
  it('reports healthy with a reachable database', async () => {
    const app = await makeServer();
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.status).toBe('ok');
    expect(body.checks.database.status).toBe('ok');
    expect(body.liveTradingEnabled).toBe(false);
  });

  it('uses the browser origin for CORS when WEB_URL has a trailing slash', async () => {
    const app = await makeServer({ WEB_URL: 'http://localhost:3001/' });
    const response = await app.inject({
      method: 'GET', url: '/health', headers: { origin: 'http://localhost:3001' },
    });
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:3001');
  });

  it('only authorizes the configured browser origin for credentialed login preflights', async () => {
    const app = await makeServer({ WEB_URL: 'http://localhost:3001' });
    const preflight = (origin: string) => app.inject({
      method: 'OPTIONS',
      url: '/api/v1/auth/login',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    });
    const trusted = await preflight('http://localhost:3001');
    expect(trusted.statusCode).toBe(204);
    expect(trusted.headers['access-control-allow-origin']).toBe('http://localhost:3001');
    expect(trusted.headers['access-control-allow-credentials']).toBe('true');
    const untrusted = await preflight('http://localhost:3000');
    expect(untrusted.headers['access-control-allow-origin']).not.toBe('http://localhost:3000');
  });

  describe('private listener foundation', () => {
    it('does not open a private listener when the feature is disabled', async () => {
      expect(startPrivateListener).toBeTypeOf('function');
      const listener = await startPrivateListener({
        env: createEnv(baseEnv),
        root: '/nonexistent/disabled-private-storage',
        resolveSession: async () => null,
        scenarioExists: async () => false,
      });
      expect(listener).toBeNull();
    });

    it('binds the private listener only to loopback when enabled', async () => {
      const reservation = createServer();
      await new Promise<void>((resolve, reject) => {
        reservation.once('error', reject);
        reservation.listen(0, '127.0.0.1', resolve);
      });
      const address = reservation.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');
      const port = address.port;
      await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
      const root = await mkdtemp(path.join(tmpdir(), 'atc-private-listener-'));
      try {
        const env = createEnv({
          ...baseEnv, AUTH_MODE: 'session', AUTH_USERNAME: 'owner',
          AUTH_PASSWORD_HASH: bcryptLikeHash, API_HOST: '127.0.0.1',
          API_URL: 'http://localhost:4000', WEB_URL: 'http://localhost:3001',
          PRIVATE_KNOWLEDGE_ENABLED: 'true', PRIVATE_KNOWLEDGE_PORT: String(port),
        });
        expect(startPrivateListener).toBeTypeOf('function');
        const listener = await startPrivateListener({
          env, root, resolveSession: async () => null, scenarioExists: async () => false,
        });
        if (!listener) throw new Error('Expected private listener');
        try {
          expect(listener.server.address()).toMatchObject({ address: '127.0.0.1', port });
          const response = await listener.inject({
            method: 'GET', url: '/api/v1/knowledge/documents', remoteAddress: '127.0.0.1',
            headers: { host: `localhost:${port}`, origin: 'http://localhost:3001' },
          });
          expect(response.statusCode).toBe(401);
        } finally { await listener.close(); }
      } finally { await rm(root, { recursive: true, force: true }); }
    });

    it('refuses to build when private knowledge is disabled', async () => {
      expect(buildPrivateServer).toBeTypeOf('function');
      await expect(buildPrivateServer({
        env: createEnv(baseEnv),
        resolveSession: async () => null,
        registerRoutes: async () => {},
      })).rejects.toThrow(/private knowledge.*disabled/i);
    });

    it('isolates private routes behind authenticated localhost access and sanitizes errors', async () => {
      const env = createEnv({
        ...baseEnv,
        PRIVATE_KNOWLEDGE_ENABLED: 'true',
        AUTH_MODE: 'session',
        AUTH_USERNAME: 'owner',
        AUTH_PASSWORD_HASH: bcryptLikeHash,
        API_HOST: '127.0.0.1',
        API_URL: 'http://localhost:4000',
        WEB_URL: 'http://localhost:3001/',
      });
      expect(buildPrivateServer).toBeTypeOf('function');
      const app = await buildPrivateServer({
        env,
        resolveSession: async (token) => token === 'valid-session'
          ? { mode: 'session', user: { id: 'owner', username: 'owner' } }
          : null,
        registerRoutes: async (server) => {
          server.get('/private/test', async () => { throw new Error('private source text'); });
        },
      });
      servers.push(app);
      const headers = {
        host: 'localhost:4001',
        origin: 'http://localhost:3001',
        cookie: 'atc_session=valid-session',
      };
      const unauthorized = await app.inject({
        method: 'GET', url: '/private/test', remoteAddress: '127.0.0.1',
        headers: { ...headers, cookie: '' },
      });
      expect(unauthorized.statusCode).toBe(401);
      const failure = await app.inject({
        method: 'GET', url: '/private/test', remoteAddress: '127.0.0.1', headers,
      });
      expect(failure.statusCode).toBe(500);
      expect(failure.body).not.toContain('private source text');
    });
  });

  it('reports degraded when the database is unreachable', async () => {
    const app = await makeServer({}, false);
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(503);
    expect(response.json().status).toBe('degraded');
  });

  it('exposes provider status without secrets', async () => {
    const app = await makeServer();
    const response = await app.inject({ method: 'GET', url: '/health/providers' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.providers.length).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain('apiKey');
  });

  it('reports development auth mode with a warning', async () => {
    const app = await makeServer();
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/status' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.mode).toBe('disabled');
    expect(body.authenticated).toBe(true);
    expect(body.warning).toContain('development-only');
    expect(body.csrfToken).toBeTruthy();
  });

  it('sets secure cross-site CSRF cookies in production', async () => {
    const app = await makeServer({
      NODE_ENV: 'production',
      AUTH_MODE: 'session',
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD_HASH: bcryptLikeHash,
      SESSION_SECRET: 'production-session-secret-with-more-than-32-characters',
      API_URL: 'https://atc-api.onrender.com',
      WEB_URL: 'https://atc-web.vercel.app',
    });
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/status' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toContain('SameSite=None');
    expect(response.headers['set-cookie']).toContain('Secure');
  });

  it('returns a structured 404', async () => {
    const app = await makeServer();
    const response = await app.inject({ method: 'GET', url: '/does-not-exist' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });

  it('protects routes when session auth is enabled', async () => {
    const app = await makeServer({
      AUTH_MODE: 'session',
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD_HASH: bcryptLikeHash,
    });
    const response = await app.inject({ method: 'GET', url: '/api/v1/system/info' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('UNAUTHORIZED');
  });
});
